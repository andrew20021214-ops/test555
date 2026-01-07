async function login() {
    const u = document.getElementById('login-username').value;
    const p = document.getElementById('login-password').value;
    
    try {
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: u, password: p })
        });
        const data = await res.json();
        
        if (data.success) {
            window.location.href = '/dashboard.html';
        } else {
            alert(data.error);
        }
    } catch (e) {
        alert('Connection Error');
    }
}

async function register() {
    const u = document.getElementById('reg-username').value;
    const p = document.getElementById('reg-password').value;
    
    try {
        const res = await fetch('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: u, password: p })
        });
        const data = await res.json();
        
        if (data.success) {
            window.location.href = '/dashboard.html';
        } else {
            alert(data.error);
        }
    } catch (e) {
        alert('Connection Error');
    }
}

function toggleAuth() {
    const login = document.getElementById('login-form');
    const reg = document.getElementById('register-form');
    
    if (login.classList.contains('hidden')) {
        login.classList.remove('hidden');
        reg.classList.add('hidden');
    } else {
        login.classList.add('hidden');
        reg.classList.remove('hidden');
    }
}

// Cookie Banner Logic
function initCookie() {
    if (!localStorage.getItem('cookiesAccepted')) {
        document.getElementById('cookie-banner').classList.remove('hidden');
    }
}
function acceptCookies() {
    localStorage.setItem('cookiesAccepted', 'true');
    document.getElementById('cookie-banner').classList.add('hidden');
}

document.addEventListener('DOMContentLoaded', initCookie);
