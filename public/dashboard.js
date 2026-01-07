async function checkAuth() {
    try {
        const res = await fetch('/api/auth/me');
        if (!res.ok) {
            window.location.href = '/';
            return;
        }
        const data = await res.json();
        document.getElementById('user-name').textContent = data.user.username;
        document.getElementById('user-avatar').textContent = data.user.username[0].toUpperCase();
    } catch (e) {
        window.location.href = '/';
    }
}

async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/';
}

// --- Tabs ---
function switchTab(tabId) {
    document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
    document.getElementById(`tab-${tabId}`).classList.remove('hidden');
    
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    // Simple logic to highlight nav
    if(tabId === 'create') document.querySelectorAll('.nav-item')[0].classList.add('active');
    if(tabId === 'scripts') {
        document.querySelectorAll('.nav-item')[1].classList.add('active');
        loadScriptsList();
    }

    const titles = { 'create': 'Create System', 'scripts': 'My Scripts' };
    document.getElementById('page-title').textContent = titles[tabId];
}

// --- Obfuscation (Fatality Port) ---
function hexEncode(str) {
    let hex = '';
    for(let i = 0; i < str.length; i++) {
        hex += ('0' + str.charCodeAt(i).toString(16)).slice(-2);
    }
    return hex;
}

function genJunk(n=15) {
    const p = [
        'local _=tick()', 'for i=1,1 do break end', 'if false then end', 
        'local t={}', 'spawn(function()end)', 'math.randomseed(tick())', 'local x=0;x=nil'
    ];
    let j = ''; 
    for(let i=0;i<n;i++) j+=p[Math.floor(Math.random()*p.length)]+'\n';
    return j;
}

function xorStr(s,k) {
    let r='';
    for(let i=0;i<s.length;i++) 
        r+=String.fromCharCode(s.charCodeAt(i)^k.charCodeAt(i%k.length));
    return r;
}

function genKey(l=24) {
    const c='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let k='';
    for(let i=0;i<l;i++) k+=c[Math.floor(Math.random()*c.length)];
    return k;
}

function escapeLua(s) {
    return s.replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\n/g,'\\n');
}

function obfuscateString(input) {
    const key = genKey();
    const xored = xorStr(input, key);
    const hexed = hexEncode(xored);
    const junk1 = genJunk(12+Math.floor(Math.random()*8));
    const junk2 = genJunk(10+Math.floor(Math.random()*6));

    const obfCode = `--Secured by KeySystem
local k="${escapeLua(key)}"
local h="`+hexed+`"
${junk1}
local function h2b(h)
    local s=""
    for i=1,#h,2 do
        s=s..string.char(tonumber(h:sub(i,i+1),16))
    end
    return s
end
local function d(s)
    local r=""
    for i=1,#s do
        r=r..string.char(bit32.bxor(string.byte(s,i),string.byte(k,(i-1)%#k+1)))
    end
    return r
end
${junk2}
pcall(loadstring(d(h2b(h))))`;
    return obfCode;
}

function obfuscateScript() {
    const el = document.getElementById('sourceScript');
    if(!el.value.trim()) { alert('Enter script first!'); return; }
    el.value = obfuscateString(el.value);
}

// --- Step Builder ---
function addStep() {
    const container = document.getElementById('stepsContainer');
    const template = document.getElementById('step-template').firstElementChild;
    const clone = template.cloneNode(true);
    
    clone.querySelector('.delete-step').onclick = () => {
        clone.remove();
        updateStepNumbers();
    };
    
    container.appendChild(clone);
    updateStepNumbers();
}

function updateStepNumbers() {
    const entries = document.getElementById('stepsContainer').querySelectorAll('.step-entry');
    entries.forEach((entry, index) => {
        entry.querySelector('.step-number').textContent = `Step #${index + 1}`;
    });
}

// --- API ---

function generateLuaLoader(scriptContent, sessionKey, domain) {
    // This is the script user puts in their game (or we give them the loadstring)
    // We want to load the raw script from our server
    const host = window.location.origin;
    
    return `
local domain = "${domain}"
local url = "${host}/keysystem/" .. domain
local raw = "${host}/raw/" .. domain

if _G.KeyInput == "${sessionKey}" then
    loadstring(game:HttpGet(raw))()
else
    setclipboard(url)
    game.StarterGui:SetCore("SendNotification", {
        Title = "Key System";
        Text = "Key copied to clipboard! Enter it in _G.KeyInput";
        Duration = 10;
    })
end
`;
}

async function createSystem() {
    const scriptContent = document.getElementById('sourceScript').value;
    const domain = document.getElementById('domainInput').value.trim();

    if (!scriptContent.trim()) { alert('Please provide a script!'); return; }
    if (!domain) { alert('Please enter a Domain ID'); return; }

    // Collect steps
    const stepEntries = document.getElementById('stepsContainer').querySelectorAll('.step-entry');
    const steps = [];
    let valid = true;

    stepEntries.forEach((entry) => {
        const title = entry.querySelector('.step-title').value;
        const url = entry.querySelector('.step-url').value;
        if (!title || !url) valid = false;
        steps.push({ title, url });
    });

    if (!valid || steps.length === 0) { alert('Fill in all steps!'); return; }

    const sessionKey = genKey(32); 
    
    // In this updated version, we store the scriptContent directly (obfuscated or not)
    // We can obfuscate it again if we want, but usually user obfuscates first.
    
    // We send to server
    try {
        const res = await fetch('/api/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                domain,
                script: scriptContent,
                steps,
                key: sessionKey
            })
        });

        const data = await res.json();
        if (data.success) {
            document.getElementById('result-box').classList.remove('hidden');
            const host = window.location.origin;
            document.getElementById('result-url').value = `${host}/keysystem/${data.domain}`;
            document.getElementById('result-raw').value = `${host}/raw/${data.domain}`;
            document.getElementById('result-loader').value = `loadstring(game:HttpGet("${host}/raw/${data.domain}" .. (_G.KeyInput and "?key=".._G.KeyInput or "")))()`;
            
            alert('System Created Successfully!');
        } else {
            alert('Error: ' + data.error);
        }
    } catch (e) {
        alert('Connection Error');
    }
}

async function loadScriptsList() {
    try {
        const res = await fetch('/api/list');
        const scripts = await res.json();
        
        const tbody = document.getElementById('scripts-table-body');
        tbody.innerHTML = '';
        
        scripts.forEach(s => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${s.domain}</td>
                <td>${s.stats.executes}</td>
                <td>${s.stats.completed}</td>
                <td>
                    <button class="btn btn-sm" onclick="generateBypass('${s.domain}')">Gen Key</button>
                    <a href="/keysystem/${s.domain}" target="_blank" class="btn btn-sm btn-secondary">View</a>
                </td>
            `;
            tbody.appendChild(tr);
        });
    } catch (e) {
        console.error(e);
    }
}

async function generateBypass(domain) {
    try {
        const res = await fetch(`/api/generate-bypass/${domain}`, { method: 'POST' });
        const data = await res.json();
        if(data.success) {
            prompt('Bypass Key for ' + domain, data.key);
        } else {
            alert('Error: ' + data.error);
        }
    } catch (e) {
        alert('Error generating key');
    }
}

// Init
document.addEventListener('DOMContentLoaded', () => {
    checkAuth();
    addStep(); // Default empty step
});
