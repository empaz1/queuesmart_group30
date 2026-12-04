var STORAGE_KEY = "queuesmartUserQueue";

function getSavedQueue() {
  try {
    var saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return saved && saved.userId === localStorage.getItem("userId") ? saved : null;
  } catch {
    clearQueue();
    return null;
  }
}

function saveQueue(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function clearQueue() {
  localStorage.removeItem(STORAGE_KEY);
}

async function loadQueueSession() {
  var response = await fetch("/api/auth/session");
  if (response.status === 401) {
    clearQueue();
    localStorage.removeItem("userId");
    window.location.replace("login_screen.html");
    throw new Error("Sign in required");
  }
  if (!response.ok) throw new Error("Could not load session");
  var session = await response.json();
  localStorage.setItem("userId", session.userId);
  return session;
}

async function signOut() {
  try {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) throw new Error("Sign out failed");
    clearQueue();
    localStorage.removeItem("role");
    localStorage.removeItem("userId");
    window.location.replace("login_screen.html");
  } catch {
    alert("Could not sign out. Try again.");
  }
}

async function requireStaffPage() {
  const session = await loadQueueSession();
  if (session.role !== "Administrator") {
    window.location.replace("user_dashboard.html");
    throw new Error("Administrator access required");
  }
}
