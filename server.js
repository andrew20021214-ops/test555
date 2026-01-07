const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const cookieParser = require('cookie-parser');
const path = require('path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = 'secret-key-system-123'; // In production use env var

app.set('trust proxy', 1); // Trust first proxy (Vercel/Heroku)

app.use(cors());
app.use(bodyParser.json({ limit: '5mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// --- In-Memory Database (Volatile) ---
// WARNING: Resets on server restart.
const db = {
    users: [], // Array of { id, username, passwordHash }
    systems: new Map() // domain -> { script, steps, key, ownerId, stats: { executes, completed } }
};

// --- Middleware ---
const auth = (req, res, next) => {
    try {
        const token = req.cookies.token;
        if (!token) return res.status(401).json({ error: 'Unauthorized' });

        const decoded = jwt.verify(token, JWT_SECRET);
        const user = db.users.find(u => u.id === decoded.id);
        
        // If user not found (server restarted), try to recover from token if possible
        // or force re-login. Here we accept the token payload if valid signature.
        if (!user) {
            // Option: Re-create user from token (session recovery)
            // or return 401. User asked for "cookie storage", implying
            // session should persist if cookie is there.
            // Let's recover the user session in memory for this request.
            req.user = { id: decoded.id, username: decoded.username };
            // Note: This user won't be in db.users array, so they can't login again 
            // with password if we don't save them, but they can use the valid token.
            // To fully support "Cookie Storage" as the *only* storage, we might need
            // to treat the token as the source of truth.
        } else {
            req.user = user;
        }
        next();
    } catch (e) {
        res.status(401).json({ error: 'Invalid Token' });
    }
};

// --- Auth Routes ---

app.post('/api/auth/register', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Fields required' });

    if (db.users.find(u => u.username === username)) {
        return res.status(400).json({ error: 'Username taken' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const newUser = {
        id: Date.now().toString(), // Simple ID
        username,
        passwordHash
    };
    db.users.push(newUser);

    const token = jwt.sign({ id: newUser.id, username: newUser.username }, JWT_SECRET, { expiresIn: '7d' });
    
    res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
    res.json({ success: true });
});

app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body;
    const user = db.users.find(u => u.username === username);

    if (!user) {
        // Since DB is volatile, users might be confused why their account is gone.
        // The warning on frontend explains this.
        return res.status(400).json({ error: 'User not found (Server might have restarted)' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });

    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
    res.json({ success: true });
});

app.get('/api/auth/me', auth, (req, res) => {
    res.json({ user: { username: req.user.username } });
});

app.post('/api/auth/logout', (req, res) => {
    res.clearCookie('token');
    res.json({ success: true });
});

// --- System Routes ---

// Create/Update System
app.post('/api/create', auth, (req, res) => {
    const { domain, script, steps } = req.body;

    if (!domain || !script || !steps) {
        return res.status(400).json({ error: 'Missing required fields' });
    }

    const cleanDomain = domain.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const key = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);

    // Check ownership if exists
    if (db.systems.has(cleanDomain)) {
        const existing = db.systems.get(cleanDomain);
        // Only allow owner to update
        if (existing.ownerId !== req.user.id) {
            // Exception: If the "owner" was lost due to restart but token has same ID (rare case)
            // or if we want to allow overwrites. 
            // Better to block overwrites for security unless it's the same user.
             return res.status(403).json({ error: 'Domain already taken' });
        }
        
        db.systems.set(cleanDomain, {
            ...existing,
            script,
            steps,
            key, // Generate new key on update? Sure.
            lastUpdated: new Date()
        });
    } else {
        db.systems.set(cleanDomain, {
            ownerId: req.user.id,
            script,
            steps,
            key,
            stats: { executes: 0, completed: 0 },
            created: new Date()
        });
    }

    res.json({ success: true, domain: cleanDomain });
});

// List User's Scripts
app.get('/api/list', auth, (req, res) => {
    const list = [];
    db.systems.forEach((val, key) => {
        if (val.ownerId === req.user.id) {
            list.push({
                domain: key,
                stats: val.stats,
                key: val.key
            });
        }
    });
    res.json(list);
});

// --- Public Routes ---

// Get Raw Script (Loadstring)
app.get('/raw/:domain', (req, res) => {
    const domain = req.params.domain.toLowerCase();
    const key = req.query.key;
    const system = db.systems.get(domain);

    if (!system) {
        return res.status(404).send('print("Script not found")');
    }

    // Verify Key
    if (!key) {
        // Case 1: No key provided -> Return Key Input GUI
        const protocol = req.protocol;
        const host = req.get('host');
        const fullHost = `${protocol}://${host}`;
        return res.send(generateLuaKeyGui(domain, fullHost));
    }

    if (key !== system.key) {
         // Case 2: Wrong key provided -> Return Notification
        return res.send(`
            warn("Invalid Key provided for ${domain}")
            if game and game.StarterGui then
                game.StarterGui:SetCore("SendNotification", {
                    Title = "Key System";
                    Text = "Invalid Key! Please check your key.";
                    Duration = 5;
                })
            end
        `);
    }

    system.stats.executes++;
    res.set('Content-Type', 'text/plain');
    res.send(system.script);
});

// Serve Key System Page
app.get('/keysystem/:domain', (req, res) => {
    const domain = req.params.domain.toLowerCase();
    const system = db.systems.get(domain);

    if (!system) {
        return res.status(404).send('<h1>Key System Not Found</h1>');
    }

    // Process steps to ensure URLs have protocol
    const processedSteps = system.steps.map(s => ({
        ...s,
        url: s.url.startsWith('http') ? s.url : `https://${s.url}`
    }));

    const html = generateClientHtml(processedSteps, domain);
    res.send(html);
});

// Verify Key / Complete Step
app.post('/api/complete/:domain', (req, res) => {
    const domain = req.params.domain.toLowerCase();
    const system = db.systems.get(domain);

    if (!system) {
        return res.status(404).json({ error: 'Not found' });
    }

    system.stats.completed++;
    res.json({ success: true, key: system.key });
});

// Generate Bypass Key (For Owner)
app.post('/api/generate-bypass/:domain', auth, (req, res) => {
    const domain = req.params.domain.toLowerCase();
    const system = db.systems.get(domain);

    if (!system) {
        return res.status(404).json({ error: 'Not found' });
    }

    if (system.ownerId !== req.user.id) {
        return res.status(403).json({ error: 'Unauthorized' });
    }

    res.json({ success: true, key: system.key });
});


// --- Helper Functions ---

function generateLuaKeyGui(domain, host) {
    return \`
-- Key System GUI
if game.CoreGui:FindFirstChild("KeySystemGUI") then
    game.CoreGui.KeySystemGUI:Destroy()
end

local ScreenGui = Instance.new("ScreenGui")
local Frame = Instance.new("Frame")
local Title = Instance.new("TextLabel")
local KeyBox = Instance.new("TextBox")
local SubmitBtn = Instance.new("TextButton")
local GetKeyBtn = Instance.new("TextButton")
local Status = Instance.new("TextLabel")

ScreenGui.Name = "KeySystemGUI"
ScreenGui.Parent = game.CoreGui
ScreenGui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling

Frame.Parent = ScreenGui
Frame.BackgroundColor3 = Color3.fromRGB(27, 28, 33)
Frame.BorderColor3 = Color3.fromRGB(99, 102, 241)
Frame.BorderSizePixel = 1
Frame.Position = UDim2.new(0.5, -150, 0.5, -100)
Frame.Size = UDim2.new(0, 300, 0, 200)
Frame.Active = true
Frame.Draggable = true

Title.Parent = Frame
Title.BackgroundColor3 = Color3.fromRGB(255, 255, 255)
Title.BackgroundTransparency = 1.000
Title.Position = UDim2.new(0, 0, 0, 10)
Title.Size = UDim2.new(1, 0, 0, 30)
Title.Font = Enum.Font.GothamBold
Title.Text = "Key System"
Title.TextColor3 = Color3.fromRGB(99, 102, 241)
Title.TextSize = 20.000

KeyBox.Parent = Frame
KeyBox.BackgroundColor3 = Color3.fromRGB(21, 22, 26)
KeyBox.BorderColor3 = Color3.fromRGB(45, 47, 54)
KeyBox.Position = UDim2.new(0.1, 0, 0.3, 0)
KeyBox.Size = UDim2.new(0.8, 0, 0, 40)
KeyBox.Font = Enum.Font.Gotham
KeyBox.PlaceholderText = "Enter Key Here..."
KeyBox.Text = ""
KeyBox.TextColor3 = Color3.fromRGB(255, 255, 255)
KeyBox.TextSize = 14.000

SubmitBtn.Parent = Frame
SubmitBtn.BackgroundColor3 = Color3.fromRGB(99, 102, 241)
SubmitBtn.BorderSizePixel = 0
SubmitBtn.Position = UDim2.new(0.1, 0, 0.6, 0)
SubmitBtn.Size = UDim2.new(0.35, 0, 0, 35)
SubmitBtn.Font = Enum.Font.GothamBold
SubmitBtn.Text = "Submit"
SubmitBtn.TextColor3 = Color3.fromRGB(255, 255, 255)
SubmitBtn.TextSize = 14.000

GetKeyBtn.Parent = Frame
GetKeyBtn.BackgroundColor3 = Color3.fromRGB(45, 47, 54)
GetKeyBtn.BorderSizePixel = 0
GetKeyBtn.Position = UDim2.new(0.55, 0, 0.6, 0)
GetKeyBtn.Size = UDim2.new(0.35, 0, 0, 35)
GetKeyBtn.Font = Enum.Font.GothamBold
GetKeyBtn.Text = "Get Key"
GetKeyBtn.TextColor3 = Color3.fromRGB(255, 255, 255)
GetKeyBtn.TextSize = 14.000

Status.Parent = Frame
Status.BackgroundColor3 = Color3.fromRGB(255, 255, 255)
Status.BackgroundTransparency = 1.000
Status.Position = UDim2.new(0, 0, 0.85, 0)
Status.Size = UDim2.new(1, 0, 0, 20)
Status.Font = Enum.Font.Gotham
Status.Text = ""
Status.TextColor3 = Color3.fromRGB(239, 68, 68)
Status.TextSize = 12.000

-- Logic
local host = "http://${host}"
local domain = "${domain}"

GetKeyBtn.MouseButton1Click:Connect(function()
    setclipboard(host .. "/keysystem/" .. domain)
    Status.Text = "Link copied to clipboard!"
    Status.TextColor3 = Color3.fromRGB(16, 185, 129)
end)

SubmitBtn.MouseButton1Click:Connect(function()
    local key = KeyBox.Text
    if key == "" then
        Status.Text = "Please enter a key!"
        Status.TextColor3 = Color3.fromRGB(239, 68, 68)
        return
    end
    
    Status.Text = "Checking..."
    Status.TextColor3 = Color3.fromRGB(255, 255, 0)
    
    local url = host .. "/raw/" .. domain .. "?key=" .. key
    local success, result = pcall(function()
        return game:HttpGet(url)
    end)
    
    if success then
        if string.find(result, "Invalid Key") then
            Status.Text = "Invalid Key!"
            Status.TextColor3 = Color3.fromRGB(239, 68, 68)
        else
            Status.Text = "Success!"
            Status.TextColor3 = Color3.fromRGB(16, 185, 129)
            wait(0.5)
            ScreenGui:Destroy()
            loadstring(result)()
        end
    else
        Status.Text = "Connection Error"
        Status.TextColor3 = Color3.fromRGB(239, 68, 68)
    end
end)
\`;
}

function generateClientHtml(processedSteps, domain) {
    // Escaping JSON for script injection
    const stepsJson = JSON.stringify(processedSteps).replace(/</g, '\\u003c');
    
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Key Verification</title>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap" rel="stylesheet">
    <style>
        body { 
            background: #0f1014; 
            color: white; 
            font-family: 'Inter', sans-serif; 
            display: flex; 
            align-items: center; 
            justify-content: center; 
            min-height: 100vh; 
            margin: 0; 
        }
        .container { 
            background: #1b1c21; 
            padding: 2.5rem; 
            border-radius: 16px; 
            width: 450px; 
            text-align: center; 
            border: 1px solid #2d2f36; 
            box-shadow: 0 10px 30px rgba(0,0,0,0.5);
        }
        h1 { color: #6366f1; margin-bottom: 8px; font-weight: 600; }
        p { color: #9ca3af; margin-bottom: 30px; }
        
        .step { 
            background: #15161a; 
            padding: 16px; 
            margin: 12px 0; 
            border-radius: 10px; 
            border: 1px solid #2d2f36; 
            display: flex; 
            justify-content: space-between; 
            align-items: center; 
            transition: all 0.3s ease;
        }
        .step.completed {
            border-color: #10b981;
            background: rgba(16, 185, 129, 0.1);
        }
        .step-info { text-align: left; }
        .step-title { font-weight: 600; font-size: 0.95rem; }
        
        .btn { 
            background: #6366f1; 
            color: white; 
            border: none; 
            padding: 8px 16px; 
            border-radius: 6px; 
            cursor: pointer; 
            text-decoration: none; 
            font-size: 0.9rem; 
            font-weight: 500;
            transition: all 0.2s;
        }
        .btn:hover { background: #4f46e5; }
        .btn.done { 
            background: #10b981; 
            pointer-events: none; 
        }

        .hidden { display: none; }
        
        #key-box { 
            margin-top: 25px; 
            background: #000; 
            padding: 15px; 
            border: 1px solid #6366f1; 
            border-radius: 8px;
            word-break: break-all; 
            color: #10b981; 
            font-family: monospace; 
            font-size: 1.1rem;
        }
        
        .loader {
            border: 3px solid #f3f3f3;
            border-radius: 50%;
            border-top: 3px solid #6366f1;
            width: 16px;
            height: 16px;
            animation: spin 1s linear infinite;
            display: inline-block;
        }
        @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }

        /* Cookie Banner */
        .cookie-banner {
            position: fixed;
            bottom: 20px;
            left: 50%;
            transform: translateX(-50%);
            background: #1b1c21;
            border: 1px solid #2d2f36;
            padding: 15px 25px;
            border-radius: 10px;
            box-shadow: 0 10px 30px rgba(0,0,0,0.5);
            display: flex;
            align-items: center;
            gap: 15px;
            z-index: 100;
            width: 90%;
            max-width: 600px;
        }
        .cookie-text { font-size: 0.9rem; color: #9ca3af; flex: 1; text-align: left; margin: 0; }
        .cookie-btn { background: #6366f1; color: white; padding: 8px 16px; border-radius: 6px; border: none; cursor: pointer; }
    </style>
</head>
<body>
    <div class="container">
        <h1>Key Guard</h1>
        <p>Complete steps to unlock your key</p>
        
        <div id="steps-list"></div>
        
        <div id="final-section" class="hidden">
            <h3 style="color: #10b981; margin-bottom: 10px;">Success!</h3>
            <div id="key-box">Generating...</div>
            <p style="font-size: 12px; margin-top: 10px;">Put this in your script: <code>_G.KeyInput = "KEY"</code></p>
        </div>
    </div>

    <div id="cookie-banner" class="cookie-banner" style="display: none;">
        <p class="cookie-text">We use cookies to ensure you get the best experience on our website.</p>
        <button class="cookie-btn" onclick="acceptCookies()">Got it</button>
    </div>

    <script>
        const steps = ${stepsJson};
        const domain = "${domain}";
        const stepsList = document.getElementById('steps-list');
        let completedCount = 0;

        // Cookie Logic
        if (!localStorage.getItem('cookiesAccepted')) {
            document.getElementById('cookie-banner').style.display = 'flex';
        }
        function acceptCookies() {
            localStorage.setItem('cookiesAccepted', 'true');
            document.getElementById('cookie-banner').style.display = 'none';
        }

        // Render Steps
        steps.forEach((step, index) => {
            const stepEl = document.createElement('div');
            stepEl.className = 'step';
            stepEl.id = 'step-' + index;
            stepEl.innerHTML = \`
                <div class="step-info">
                    <div class="step-title">\${step.title}</div>
                </div>
                <div>
                    <a href="\${step.url}" target="_blank" class="btn" onclick="startStep(\${index}, this)">Go</a>
                </div>
            \`;
            stepsList.appendChild(stepEl);
        });

        function startStep(index, btn) {
            if(btn.innerText === "Done") return;

            // Wait a bit to ensure tab opens
            setTimeout(() => {
                btn.innerHTML = '<div class="loader"></div>';
                
                // 15 seconds wait time (Simulated check)
                setTimeout(() => {
                    btn.innerText = "Done";
                    btn.classList.add('done');
                    
                    // Highlight row green
                    document.getElementById('step-' + index).classList.add('completed');
                    
                    checkAllDone();
                }, 10000); 
            }, 500);
        }

        function checkAllDone() {
            completedCount++;
            if (completedCount === steps.length) {
                getKey();
            }
        }

        async function getKey() {
            document.getElementById('final-section').classList.remove('hidden');
            
            try {
                const res = await fetch('/api/complete/' + domain, { method: 'POST' });
                const data = await res.json();
                
                if (data.success) {
                    document.getElementById('key-box').innerText = data.key;
                } else {
                    document.getElementById('key-box').innerText = "Error fetching key";
                }
            } catch (e) {
                document.getElementById('key-box').innerText = "Connection Error";
            }
        }
    </script>
</body>
</html>`;
}

// Start Server
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
    });
}

module.exports = app;
