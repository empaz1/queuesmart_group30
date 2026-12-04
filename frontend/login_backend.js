//this connects with login_screen.html and server_backend.js
document.addEventListener("DOMContentLoaded",() => {
    const loginView = document.getElementById("login-view");
    const registerView = document.getElementById("register-view");
    const viewSwitches = document.querySelectorAll(".view-switch");

    const BASE_URL = window.location.origin;

    let adminMode = false;
    const toggleAdminLink = document.getElementById("toggle-admin-login");
    const rolePrompt = document.getElementById("role-prompt");
    const rolePill = document.getElementById("role-pill");
    const loginHeading = document.getElementById("login-title") || loginView?.querySelector("h1, h2");
    const loginSubtitle = document.getElementById("login-subtitle") || loginView?.querySelector(".login-intro");
    const loginSubmitBtn = document.getElementById("login-submit-btn") || loginView?.querySelector("button[type='submit']");
    const usernameInput = document.getElementById("username");

    toggleAdminLink?.addEventListener("click", (event) => {
        event.preventDefault();
        adminMode = !adminMode;
        if (rolePill) {
            rolePill.textContent = adminMode ? "Administrator Portal" : "Standard User Portal";
            rolePill.style.background = adminMode ? "#1e293b" : "#e8eef5";
            rolePill.style.color = adminMode ? "#f8fafc" : "#1f3a5f";
        }
        if (loginHeading) {
            loginHeading.textContent = adminMode
                ? "QueueSmart Admin Login"
                : "Welcome to QueueSmart";
        }
        if (loginSubtitle) {
            loginSubtitle.textContent = adminMode
                ? "Sign in with an administrator account to manage services, queues, and reports."
                : "Login or register to continue to your account.";
        }
        if (loginSubmitBtn) {
            loginSubmitBtn.textContent = adminMode ? "Login as Admin" : "Login";
            loginSubmitBtn.classList.toggle("admin-mode", adminMode);
        }
        if (rolePrompt) {
            rolePrompt.textContent = adminMode ? "Standard User?" : "Admin?";
        }
        toggleAdminLink.textContent = adminMode
            ? "Click here for User Login"
            : "Click here for Admin Login";

        if (usernameInput) {
            usernameInput.placeholder = adminMode
                ? "admin1@queuesmart.local"
                : "you@example.com";
            if (adminMode && !usernameInput.value.trim()) {
                usernameInput.value = "admin1@queuesmart.local";
            } else if (!adminMode && usernameInput.value.trim() === "admin1@queuesmart.local") {
                usernameInput.value = "";
            }
        }
    });


//the switch between register and login
    viewSwitches.forEach(btn => {
        btn.addEventListener("click", (event) => {
            event.preventDefault();
            if(event.target.dataset.view == "register") {
                loginView.hidden = true;
                registerView.hidden = false;  
            } else {
                registerView.hidden = true;
                loginView.hidden = false;
            }
        });
    });

//register screen
    const registerForm = document.querySelector("#register-view form");
    registerForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const email = document.getElementById("register-email").value;
        const password = document.getElementById("register-password").value;
        const confirm = document.getElementById("confirm-password").value;

        if (password !== confirm) {
            return alert("Passwords do not match ");
        }
        try {
            const response = await fetch(`${BASE_URL}/api/auth/register`,{
                method: "POST",
                headers: {"Content-Type": "application/json" }, 
                body: JSON.stringify({username: email, password, role: "User"}) 
            });
            const data = await response.json();

            if (response.ok) {
                alert("Account is created! ");
                document.querySelector('.view-switch[data-view="login"]').click();
            } else {
                alert(data.error || "Registration error. Please try again.")
            }
        } catch (error) {
            alert("Error connecting to backend.");
    }
    
});

//login screen
    const loginForm = document.querySelector("#login-view form");
    loginForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const email = document.getElementById("username").value;
        const password = document.getElementById("password").value;

        try {
            const response = await fetch(`${BASE_URL}/api/auth/login`,{
                method: "POST",
                headers: {"Content-Type": "application/json" }, 
                body: JSON.stringify({ username: email, password }) 
            });
            const data = await response.json();

            if (response.ok) {
                const resolvedRole = data.role || (adminMode ? "Administrator" : "User");
                localStorage.setItem(
                    "userId",
                    data.userId || (resolvedRole === "Administrator" ? "admin1" : "u1")
                );
                localStorage.setItem("role", resolvedRole);

                if (resolvedRole === "Administrator") {
                    window.location.href = "admin_dashboard.html";
                } else {
                    window.location.href = "user_dashboard.html";
                }
            } else {
                alert(data.error || "Login error. Please try again.");
            }
        } catch (error) {
            alert("Error connecting to backend.");
        }
    });
});