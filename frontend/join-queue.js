var listDiv = document.getElementById("service-list");
var waitText = document.getElementById("wait-time");
var joinBtn = document.getElementById("join-btn");
var leaveBtn = document.getElementById("leave-btn");
var message = document.getElementById("message");

var userName = "";
var services = [];
var estimates = {};
var selected = null;
var joining = false;
var inService = false;

function getUserId() {
  return localStorage.getItem("userId");
}

function getWait(service) {
  return estimates[service.id]?.waitTime ?? 0;
}

// Format wait time
function formatWait(waitTime, source) {
  var text = waitTime + " minutes";

  if (source === "historical") {
    text += " (based on history)";
  }

  return text;
}

// Get smart estimates for services
function loadEstimates() {
  estimates = {};

  return Promise.all(services.map(function (s) {
    return fetch("/api/join-queue/" + s.id + "/estimate")
      .then(function (res) {
        if (!res.ok) {
          if (res.status === 404) return null;
          throw new Error("Could not load estimate");
        }
        return res.json();
      })
      .then(function (data) {
        estimates[s.id] = data;
      })
      .catch(function () {
        estimates[s.id] = null;
      });
  }));
}

// refresh queue information
function refreshQueues() {
  return loadEstimates()
    .then(function () {
      showServices();

      if (selected !== null) {
        highlight(selected.id);

        if (getSavedQueue() === null && !joining) {
          var estimate = estimates[selected.id];
          waitText.textContent = formatWait(
            getWait(selected),
            estimate ? estimate.estimateSource : "default"
          );
        }
      }
    });
}

function showServices() {
  listDiv.replaceChildren();
  services.filter(function (s) { return estimates[s.id]; }).forEach(function (s) {
    var card = document.createElement("div");
    var estimate = estimates[s.id];
    card.className = "service";
    card.setAttribute("data-id", s.id);
    var title = document.createElement("h3");
    title.textContent = s.name;
    var waiting = document.createElement("p");
    waiting.textContent = estimate.waiting + " people waiting";
    var wait = document.createElement("p");
    wait.textContent = "About " + getWait(s) + " min";
    card.append(title, waiting, wait);
    if (estimate.acceptingArrivals === false) {
      var closed = document.createElement("p");
      closed.textContent = "Closed to arrivals";
      card.append(closed);
    }

    if (estimate && estimate.estimateSource === "historical") {
      var note = document.createElement("p");
      note.textContent = "Based on past wait times";
      card.appendChild(note);
    }

    card.addEventListener("click", function () {
      selectService(s);
    });
    listDiv.appendChild(card);
  });
}

function selectService(service) {
  if (joining) {
    return;
  }

  if (getSavedQueue() !== null) {
    message.textContent = "Leave your current queue before picking another service.";
    return;
  }

  selected = service;

  var estimate = estimates[service.id];

  waitText.textContent = formatWait(
    getWait(service),
    estimate ? estimate.estimateSource : "default"
  );

  message.textContent = "";
  highlight(service.id);
  updateButtons();
}

function highlight(id) {
  var cards = document.querySelectorAll(".service");
  for (var i = 0; i < cards.length; i++) {
    if (Number(cards[i].getAttribute("data-id")) === id) {
      cards[i].classList.add("selected");
    } else {
      cards[i].classList.remove("selected");
    }
  }
}

function updateButtons() {
  var inQueue = getSavedQueue() !== null;
  joinBtn.disabled = joining || inQueue || selected === null || !estimates[selected.id]?.acceptingArrivals;
  leaveBtn.disabled = !inQueue || inService;
}

joinBtn.addEventListener("click", function () {
  if (selected === null) {
    message.textContent = "Please select a service first.";
    return;
  }

  if (!estimates[selected.id]?.acceptingArrivals) return;

  if (!getUserId()) {
    message.textContent = "Please log in before joining a queue.";
    return;
  }

  joining = true;
  joinBtn.disabled = true;

  fetch("/api/join-queue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: getUserId(),
      name: userName,
      serviceId: selected.id
    })
  })
    .then(function (res) {
      return res.json().then(function (data) {
        return { ok: res.ok, data: data };
      });
    })
    .then(function (result) {
      if (!result.ok) {
        message.textContent = result.data.error || "Could not join the queue.";
        return refreshQueues().catch(function () {});
      }

      saveQueue({ serviceId: selected.id, userId: getUserId() });

      waitText.textContent = formatWait(
        result.data.waitTime,
        result.data.estimateSource
      );

      message.textContent = result.data.message + " Your position is #" + result.data.position + ".";

      refreshQueues().catch(function () {
        message.textContent += " Queue list could not refresh.";
      });
    })
    .catch(function () {
      message.textContent = "Could not reach the server.";
    })
    .finally(function () {
      joining = false;
      updateButtons();
    });
});

leaveBtn.addEventListener("click", function () {
  var saved = getSavedQueue();
  if (saved === null) {
    return;
  }

  leaveBtn.disabled = true;

  fetch("/api/join-queue/" + saved.serviceId + "/users/" + saved.userId, {
    method: "DELETE"
  })
    .then(function (res) {
      // 404 means we're already out of the queue
      if (!res.ok && res.status !== 404) {
        message.textContent = "Could not leave the queue. Try again.";
        return;
      }

      clearQueue();
      selected = null;
      waitText.textContent = "Select a service";
      highlight(-1);
      message.textContent = "You left the queue.";

      refreshQueues().catch(function () {
        message.textContent += " Queue list could not refresh.";
      });
    })
    .catch(function () {
      message.textContent = "Could not reach the server.";
    })
    .finally(function () {
      updateButtons();
    });
});

loadQueueSession()
  .then(async function (session) {
    const userId = encodeURIComponent(session.userId);
    const [catalog, active, profile] = await Promise.all([
      fetch("/api/services"), fetch("/api/queue/user/" + userId), fetch("/api/profile/" + userId)
    ]);
    if (!catalog.ok || !active.ok) throw new Error("Could not load queue data");
    services = await catalog.json();
    const ticket = await active.json();
    userName = profile.ok ? (await profile.json()).fullName : "Guest";
    inService = ticket.status === "Now Serving";
    if (ticket.active) {
      saveQueue({ userId: session.userId, serviceId: ticket.serviceId });
      selected = services.find(service => service.id === ticket.serviceId) ?? null;
      message.textContent = inService
        ? "You're now being served by " + ticket.service + "."
        : "You're already in the " + ticket.service + " queue.";
      waitText.textContent = ticket.estimatedWaitMinutes + " minutes";
    } else {
      clearQueue();
    }
    await refreshQueues();
    updateButtons();
  })
  .catch(function () {
    message.textContent = "Could not load services.";
  });
