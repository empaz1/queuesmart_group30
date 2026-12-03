var listDiv = document.getElementById("service-list");
var waitText = document.getElementById("wait-time");
var joinBtn = document.getElementById("join-btn");
var leaveBtn = document.getElementById("leave-btn");
var message = document.getElementById("message");

var userName = "Guest";
var services = [];
var queues = [];
var estimates = {};
var selected = null;
var joining = false;

function getUserId() {
  return localStorage.getItem("userId");
}

function getWaiting(serviceId) {
  var q = queues.find(function (q) {
    return q.serviceId === serviceId;
  });
  return q ? q.users.length : 0;
}

function getWait(service) {
  if (estimates[service.id]) {
    return estimates[service.id].waitTime;
  }
  return getWaiting(service.id) * service.duration;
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
  return fetch("/api/queues")
    .then(function (res) {
      if (!res.ok) {
        throw new Error("Could not load queues");
      }
      return res.json();
    })
    .then(function (data) {
      queues = data;
      return loadEstimates();
    })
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
  listDiv.innerHTML = "";
  services.forEach(function (s) {
    var card = document.createElement("div");
    var estimate = estimates[s.id];
    var waiting = estimate ? estimate.waiting : getWaiting(s.id);

    card.className = "service";
    card.setAttribute("data-id", s.id);
    card.innerHTML = "<h3>" + s.name + "</h3>" +
      "<p>" + waiting + " people waiting</p>" +
      "<p>About " + getWait(s) + " min</p>";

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
  joinBtn.disabled = joining || inQueue || selected === null;
  leaveBtn.disabled = !inQueue;
}

joinBtn.addEventListener("click", function () {
  if (selected === null) {
    message.textContent = "Please select a service first.";
    return;
  }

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
        return;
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

Promise.all([
  fetch("/api/services").then(function (res) {
    if (!res.ok) {
      throw new Error("Could not load services");
    }
    return res.json();
  }),
  fetch("/api/queues").then(function (res) {
    if (!res.ok) {
      throw new Error("Could not load queues");
    }
    return res.json();
  })
])
  .then(function (results) {
    services = results[0];
    queues = results[1];
    return loadEstimates();
  })
  .then(function () {
    showServices();

    var saved = getSavedQueue();
    if (saved !== null) {
      selected = services.find(function (s) {
        return s.id === saved.serviceId;
      });

      if (selected) {
        highlight(selected.id);
        message.textContent = "You're already in the " + selected.name + " queue.";

        fetch("/api/join-queue/" + saved.serviceId + "/users/" + saved.userId + "/status")
          .then(function (res) {
            return res.json();
          })
          .then(function (data) {
            if (!data.error && data.position > 0) {
              waitText.textContent = formatWait(
                data.waitTime,
                data.estimateSource
              );
            } else {
              clearQueue();
              selected = null;
              waitText.textContent = "Select a service";
              highlight(-1);
              message.textContent = "You're no longer in that queue.";
              updateButtons();
            }
          })
          .catch(function () {
            message.textContent = "Could not load your queue status.";
          });
      }
    }

    updateButtons();
  })
  .catch(function () {
    message.textContent = "Could not load services.";
  });
