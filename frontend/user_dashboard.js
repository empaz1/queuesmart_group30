const API_BASE = "/api";
let CURRENT_USER_ID;

var currentQueues = [];
var canceledQueues = [];
var queueHistory = [];
var notifications = [];

var currentTab = "current";
var selectedNotificationId = null;

async function loadAllBackendData() {
  await Promise.all([
    fetchActiveQueue(),
    fetchHistoryData(),
    fetchNotificationData(),
    fetchProfile()
  ]);
  renderQueues();
  updateBadge();
}

async function fetchActiveQueue() {
  try {
    const res = await fetch(`${API_BASE}/queue/user/${CURRENT_USER_ID}`);
    if (!res.ok) throw new Error("Request failed");
    const data = await res.json();
    currentQueues = [];
    if (data.active) {
      currentQueues.push({
        ticket: data.ticket,
        serviceId: data.serviceId,
        service: data.service,
        wait: `${data.estimatedWaitMinutes} mins`,
        position: data.position,
        inService: data.status === "Now Serving",
        date: "Today"
      });
    }
  } catch (err) {
    console.error("Error fetching active queue:", err);
  }
}

async function fetchHistoryData() {
  try {
    const res = await fetch(`${API_BASE}/history/${CURRENT_USER_ID}`);
    if (!res.ok) throw new Error("Request failed");
    const data = await res.json();
    canceledQueues = [];
    queueHistory = [];

    data.forEach(item => {
      if (item.status === "Cancelled") {
        canceledQueues.push({
          ticket: item.ticket,
          service: item.service,
          started: item.date,
          canceled: "Cancelled"
        });
      } else {
        queueHistory.push({
          ticket: item.ticket,
          service: item.service,
          totalWait: "Completed",
          started: item.date,
          ended: item.date
        });
      }
    });
  } catch (err) {
    console.error("Error loading history:", err);
  }
}

async function fetchNotificationData() {
  try {
    const res = await fetch(`${API_BASE}/notifications/${CURRENT_USER_ID}`);
    if (!res.ok) throw new Error("Request failed");
    const data = await res.json();
    notifications = data.map(n => ({
      id: n.notificationId,
      title: "Queue notification",
      msg: n.message,
      read: n.status === "viewed"
    }));
  } catch (err) {
    console.error("Error loading notifications:", err);
  }
}

function showPage(pageName) {
  document.getElementById("page-dashboard").classList.add("hide");
  document.getElementById("page-notifications").classList.add("hide");
  document.getElementById("page-service").classList.add("hide");

  document.getElementById("nav-dash").classList.remove("active");
  document.getElementById("nav-service").classList.remove("active");
  document.getElementById("nav-notif").classList.remove("active");

  if (pageName === "dashboard") {
    document.getElementById("page-dashboard").classList.remove("hide");
    document.getElementById("nav-dash").classList.add("active");
    renderQueues();
  } else if (pageName === "notifications") {
    document.getElementById("page-notifications").classList.remove("hide");
    document.getElementById("nav-notif").classList.add("active");
    renderNotifications();
  } else if (pageName === "service") {
    document.getElementById("page-service").classList.remove("hide");
    document.getElementById("nav-service").classList.add("active");
  }
}

function changeQueueTab(tabName) {
  currentTab = tabName;

  document.getElementById("tab-current").classList.remove("active");
  document.getElementById("tab-canceled").classList.remove("active");
  document.getElementById("tab-history").classList.remove("active");

  if (tabName === "current") {
    document.getElementById("tab-current").classList.add("active");
  } else if (tabName === "canceled") {
    document.getElementById("tab-canceled").classList.add("active");
  } else if (tabName === "history") {
    document.getElementById("tab-history").classList.add("active");
  }

  renderQueues();
}

function escapeHtml(value) {
  const span = document.createElement("span");
  span.textContent = value;
  return span.innerHTML;
}

function renderQueues() {
  var list = document.getElementById("queue-list");
  list.innerHTML = "";

  if (currentTab === "current") {
    if (currentQueues.length === 0) {
      list.innerHTML = `
        <div class='empty-box'>
          <p style="margin-bottom: 12px;">You are not currently in any queue.</p>
          <a class="btn btn-red" href="join-queue.html">Join a queue</a>
        </div>`;
      return;
    }

    for (var i = 0; i < currentQueues.length; i++) {
      var item = currentQueues[i];
      if (item.inService) {
        list.innerHTML += "<div class='card'><div class='card-title'>" +
          escapeHtml(item.service) + " (" + escapeHtml(item.ticket) + ")</div>" +
          "<span>Now Serving</span></div>";
        continue;
      }
      list.innerHTML += 
        "<div class='card clickable' onclick='openQueueModal()'>" +
          "<div>" +
            "<div class='card-title'>" + escapeHtml(item.service) + " (" + escapeHtml(item.ticket) + ")</div>" +
            "<div class='card-details'>" +
              "<span>Position: <b>#" + item.position + "</b></span>" +
              "<span>Est. Wait Time: <b>" + item.wait + "</b></span>" +
            "</div>" +
          "</div>" +
          "<div class='queue-number-box'>#" + item.position + "</div>" +
        "</div>";
    }
  }

  if (currentTab === "canceled") {
    if (canceledQueues.length === 0) {
      list.innerHTML = "<div class='empty-box'>No canceled queues.</div>";
      return;
    }

    for (var i = 0; i < canceledQueues.length; i++) {
      var item = canceledQueues[i];
      list.innerHTML += 
        "<div class='card'>" +
          "<div>" +
            "<div class='card-title'>" + escapeHtml(item.service) + " (" + escapeHtml(item.ticket) + ")</div>" +
            "<div class='card-details'>" +
              "<span>Date: <b>" + escapeHtml(item.started) + "</b></span>" +
            "</div>" +
          "</div>" +
          "<div class='tag tag-canceled'>Canceled</div>" +
        "</div>";
    }
  }

  if (currentTab === "history") {
    if (queueHistory.length === 0) {
      list.innerHTML = "<div class='empty-box'>No history found.</div>";
      return;
    }

    for (var i = 0; i < queueHistory.length; i++) {
      var item = queueHistory[i];
      list.innerHTML += 
        "<div class='card'>" +
          "<div>" +
            "<div class='card-title'>" + escapeHtml(item.service) + " (" + escapeHtml(item.ticket) + ")</div>" +
            "<div class='card-details'>" +
              "<span>Date: <b>" + escapeHtml(item.started) + "</b></span>" +
            "</div>" +
          "</div>" +
          "<div class='tag tag-history'>Completed</div>" +
        "</div>";
    }
  }
}

function openQueueModal() {
  if (currentQueues.length === 0) return;
  var queue = currentQueues[0];
  document.getElementById("qm-title").innerText = queue.service;
  document.getElementById("qm-text").innerText = 
    "You are holding ticket " + queue.ticket + ". Would you like to stay in line or cancel your spot?";
  document.getElementById("queue-modal").classList.remove("hide");
}

function closeQueueModal() {
  document.getElementById("queue-modal").classList.add("hide");
}

async function cancelSelectedQueue() {
  try {
    const res = await fetch(`${API_BASE}/join-queue/${currentQueues[0].serviceId}/users/${CURRENT_USER_ID}`, { method: "DELETE" });

    if (res.ok) {
      closeQueueModal();
      clearQueue();
      await loadAllBackendData();
    } else {
      alert("Could not cancel your queue.");
    }
  } catch (err) {
    console.error("Failed to cancel queue:", err);
  }
}

function renderNotifications() {
  var list = document.getElementById("notif-list");
  list.innerHTML = "";

  if (notifications.length === 0) {
    list.innerHTML = "<div class='empty-box'>No notifications.</div>";
    return;
  }

  for (var i = 0; i < notifications.length; i++) {
    var notif = notifications[i];
    var unreadClass = notif.read ? "" : "unread";
    var statusText = notif.read ? "Read" : "Unread";
    var statusClass = notif.read ? "status-read" : "status-unread";

    list.innerHTML += 
      "<div class='notif-card " + unreadClass + "' onclick='openNotifModal(" + i + ")'>" +
        "<div class='notif-top'>" +
          "<div class='notif-title'>" + notif.title + "</div>" +
        "</div>" +
        "<div class='notif-msg'>" + escapeHtml(notif.msg) + "</div>" +
        "<div class='notif-status " + statusClass + "'>" + statusText + "</div>" +
      "</div>";
  }
}

async function updateNotification(id, action, method = "PATCH") {
  const path = method === "DELETE" ? "item/" + id : id + "/" + action;
  try {
    const res = await fetch(`${API_BASE}/notifications/${path}`, { method });
    if (!res.ok) throw new Error("Request failed");
    await fetchNotificationData();
    updateBadge();
    renderNotifications();
    return true;
  } catch {
    alert("Could not update the notification.");
    return false;
  }
}

async function openNotifModal(index) {
  const notif = notifications[index];
  selectedNotificationId = notif.id;
  document.getElementById("nm-title").textContent = notif.title;
  document.getElementById("nm-msg").textContent = notif.msg;
  document.getElementById("notif-modal").classList.remove("hide");
  if (!notif.read) await updateNotification(notif.id, "read");
}

function closeNotifModal() {
  document.getElementById("notif-modal").classList.add("hide");
  selectedNotificationId = null;
}

async function deleteNotif() {
  if (selectedNotificationId !== null && await updateNotification(selectedNotificationId, null, "DELETE")) {
    closeNotifModal();
  }
}

async function markUnread() {
  if (selectedNotificationId !== null && await updateNotification(selectedNotificationId, "unread")) {
    closeNotifModal();
  }
}

async function fetchProfile() {
  const response = await fetch(`${API_BASE}/profile/${CURRENT_USER_ID}`);
  if (!response.ok) return;
  const profile = await response.json();
  document.getElementById("profile-name").value = profile.fullName;
  document.getElementById("profile-email").value = profile.email;
  document.getElementById("profile-phone").value = profile.phone ?? "";
  document.getElementById("profile-email-alerts").checked = !!profile.preferences?.emailAlerts;
  document.getElementById("profile-sms-alerts").checked = !!profile.preferences?.smsAlerts;
}

document.getElementById("profile-form").addEventListener("submit", async function (event) {
  event.preventDefault();
  const notice = document.getElementById("profile-notice");
  try {
    const res = await fetch(`${API_BASE}/profile/${CURRENT_USER_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: document.getElementById("profile-name").value,
        phone: document.getElementById("profile-phone").value || null,
        preferences: {
          emailAlerts: document.getElementById("profile-email-alerts").checked,
          smsAlerts: document.getElementById("profile-sms-alerts").checked
        }
      })
    });
    const data = await res.json();
    notice.textContent = res.ok ? data.message : data.error;
  } catch {
    notice.textContent = "Could not update your profile.";
  }
});

function updateBadge() {
  var count = 0;
  for (var i = 0; i < notifications.length; i++) {
    if (!notifications[i].read) {
      count++;
    }
  }

  var badge = document.getElementById("badge");
  badge.innerText = count;
  if (count === 0) {
    badge.classList.add("hide");
  } else {
    badge.classList.remove("hide");
  }
}

loadQueueSession().then(session => {
  CURRENT_USER_ID = encodeURIComponent(session.userId);
  return loadAllBackendData();
}).catch(() => {
  document.getElementById("queue-list").textContent = "Could not load your dashboard.";
});
