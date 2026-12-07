const $ = selector => document.querySelector(selector);
let queues = [];
let selectedService = null;
let cancelCustomer = null;
let editingCustomer = null;
let busy = false;

async function api(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (response.status === 401) window.location.replace("login_screen.html");
  if (!response.ok) throw new Error(body.error || "QueueSmart request failed.");
  return body;
}

function notice(message) {
  $("#dashboard-notice").textContent = message;
}

function cell(label, text) {
  const td = document.createElement("td");
  td.dataset.label = label;
  td.textContent = text;
  return td;
}

function renderQueue() {
  const queue = queues.find(item => item.serviceId === selectedService);
  const users = queue?.users ?? [];
  $("#service-select").value = selectedService ?? "";
  $("#total-people").textContent = users.length;
  $("#queue-status").textContent = queue ? (queue.acceptingArrivals ? "Open" : "Closed") : "Unavailable";
  $("#flow-status").textContent = queue ? (queue.flowPaused ? "Paused" : "Active") : "Unavailable";
  $("#toggle-arrivals").textContent = queue?.acceptingArrivals === false ? "Open to arrivals" : "Close to arrivals";
  $("#toggle-flow").textContent = queue?.flowPaused ? "Resume flow" : "Pause flow";
  $("#toggle-flow").setAttribute("aria-pressed", String(Boolean(queue?.flowPaused)));
  $("#toggle-arrivals").disabled = busy || !queue;
  $("#toggle-flow").disabled = busy || !queue;
  $("#queue-count-label").textContent = `${users.length} waiting`;
  const serving = queue?.nowServing;
  $("#call-next").disabled = busy || !users.length || queue.flowPaused || Boolean(serving);
  $("#now-serving").hidden = !serving;
  $("#serving-name").textContent = serving?.name ?? "";
  $("#finish-service").disabled = busy || !serving;

  const body = $("#manage-queue-list");
  body.replaceChildren();
  users.forEach((user, index) => {
    const row = document.createElement("tr");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "table-action is-danger";
    cancel.textContent = "Cancel";
    cancel.disabled = busy;
    cancel.addEventListener("click", () => {
      cancelCustomer = { serviceId: queue.serviceId, ...user };
      $("#cancel-customer-name").textContent = user.name;
      $("#cancel-modal").classList.remove("hide");
    });
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "table-action";
    edit.textContent = "Edit wait";
    edit.disabled = busy;
    edit.addEventListener("click", () => {
      editingCustomer = { serviceId: queue.serviceId, entryId: user.entryId };
      $("#etm-customer-name").textContent = user.name;
      $("#new-wait-time").value = user.waitTime;
      $("#clear-wait-override").disabled = user.manualWaitMinutes === null;
      $("#edit-time-modal").classList.remove("hide");
    });
    const actions = cell("Actions", "");
    const buttons = document.createElement("div");
    buttons.className = "row-actions";
    buttons.append(edit, cancel);
    actions.append(buttons);
    const wait = `${user.waitTime} min${user.manualWaitMinutes === null ? "" : " (manual)"}`;
    row.append(cell("Position", index + 1), cell("Customer", user.name), cell("Est. wait", wait), actions);
    body.append(row);
  });
  if (!users.length) {
    const row = document.createElement("tr");
    const empty = cell("Queue", "No customers are waiting.");
    empty.colSpan = 4;
    row.append(empty);
    body.append(row);
  }
}

function showPage(page) {
  for (const name of ["dashboard", "queues", "reports"]) {
    const active = name === page;
    $(`#page-${name}`).classList.toggle("hide", !active);
    const button = $(`#nav-${name === "dashboard" ? "dash" : name}`);
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

async function refresh() {
  const [dashboard, openQueues] = await Promise.all([
    api("/api/admin/dashboard"), api("/api/queues?controls=1")
  ]);
  queues = openQueues.map(queue => ({
    ...queue,
    service: dashboard.services.find(service => service.id === queue.serviceId)
  })).filter(queue => queue.service);

  if (!queues.some(queue => queue.serviceId === selectedService)) {
    selectedService = queues[0]?.serviceId ?? null;
  }
  $("#admin-queue-list").replaceChildren();
  $("#service-select").replaceChildren();
  for (const queue of queues) {
    const { name, duration } = queue.service;
    $("#service-select").append(new Option(name, queue.serviceId));
    const card = document.createElement("button");
    card.className = "service-card";
    card.type = "button";
    const title = document.createElement("strong");
    title.textContent = name;
    const detail = document.createElement("span");
    detail.textContent = `${queue.users.length} waiting · Expected duration ${duration} minutes`;
    card.append(title, detail);
    card.addEventListener("click", () => {
      selectedService = queue.serviceId;
      renderQueue();
      showPage("queues");
    });
    $("#admin-queue-list").append(card);
  }
  $("#admin-summary").textContent = `${dashboard.totalServices} services · ${dashboard.totalQueuedUsers} waiting`;
  renderQueue();
}

async function mutate(path, options, success) {
  if (busy) return;
  busy = true;
  renderQueue();
  try {
    await api(path, options);
    notice(success);
    await refresh();
  } catch (err) {
    notice(err.message);
    await refresh().catch(() => {});
  } finally {
    busy = false;
    renderQueue();
  }
}

$(".nav-menu").addEventListener("click", event => {
  const button = event.target.closest("[data-page]");
  if (button) showPage(button.dataset.page);
});
$("#back-to-services").addEventListener("click", () => showPage("dashboard"));
$("#service-select").addEventListener("change", event => {
  selectedService = Number(event.target.value);
  renderQueue();
});
function updateControl(field, value, message) {
  mutate(`/api/queues/${selectedService}/controls`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ [field]: value })
  }, message);
}

$("#toggle-arrivals").addEventListener("click", () => {
  const queue = queues.find(item => item.serviceId === selectedService);
  if (!queue) return;
  updateControl("acceptingArrivals", !queue.acceptingArrivals,
    queue.acceptingArrivals ? "Queue closed to arrivals." : "Queue open to arrivals.");
});

$("#toggle-flow").addEventListener("click", () => {
  const queue = queues.find(item => item.serviceId === selectedService);
  if (!queue) return;
  updateControl("flowPaused", !queue.flowPaused, queue.flowPaused ? "Queue flow resumed." : "Queue flow paused.");
});

function closeWaitEditor() {
  editingCustomer = null;
  $("#edit-time-modal").classList.add("hide");
}

function saveWait(minutes) {
  if (!editingCustomer) return;
  const { serviceId, entryId } = editingCustomer;
  closeWaitEditor();
  mutate(`/api/queues/${serviceId}/entries/${entryId}/wait`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ minutes })
  }, minutes === null ? "Calculated wait restored." : `Wait updated to ${minutes} minutes.`);
}

$("#close-edit-modal").addEventListener("click", closeWaitEditor);
$("#clear-wait-override").addEventListener("click", () => saveWait(null));
$("#wait-form").addEventListener("submit", event => {
  event.preventDefault();
  if (event.currentTarget.reportValidity()) saveWait($("#new-wait-time").valueAsNumber);
});

$("#call-next").addEventListener("click", () => {
  mutate(`/api/admin/queues/${selectedService}/start-service`, { method: "POST" },
    "The next customer was called.");
});

$("#finish-service").addEventListener("click", () => {
  const queue = queues.find(item => item.serviceId === selectedService);
  if (!queue?.nowServing) return;
  mutate(`/api/admin/queues/${queue.serviceId}/entries/${queue.nowServing.entryId}/finish-service`,
    { method: "POST" }, "Service completed.");
});

$("#close-cancel-modal").addEventListener("click", () => {
  cancelCustomer = null;
  $("#cancel-modal").classList.add("hide");
});
$("#confirm-cancel").addEventListener("click", () => {
  if (!cancelCustomer) return;
  const { serviceId, id } = cancelCustomer;
  $("#close-cancel-modal").click();
  mutate(`/api/queues/${serviceId}/users/${encodeURIComponent(id)}`,
    { method: "DELETE" }, "Queue entry canceled.");
});
$("#back-to-dash-from-reports").addEventListener("click", () => showPage("dashboard"));

function getReportQueryParams() {
  const params = new URLSearchParams();
  const fields = { startDate: "#report-start-date", endDate: "#report-end-date", serviceId: "#report-service-id" };
  for (const [field, selector] of Object.entries(fields)) {
    const value = $(selector).value;
    if (value) params.set(field, value);
  }
  return params;
}

$("#generate-report-btn").addEventListener("click", async () => {
  const msgEl = $("#report-message");
  const params = getReportQueryParams();
  const url = "/api/admin/reports" + (params.toString() ? `?${params.toString()}` : "");

  try {
    const data = await api(url);

    if (msgEl) msgEl.textContent = `Report generated at ${data.generatedAt}`;
    $("#rep-total-entries").textContent = data.summary?.totalEntries ?? 0;
    $("#rep-total-served").textContent = data.summary?.totalServed ?? 0;
    $("#rep-total-in-service").textContent = data.summary?.totalInService ?? 0;
    $("#rep-total-waiting").textContent = data.summary?.totalWaiting ?? 0;
    $("#rep-total-canceled").textContent = data.summary?.totalCanceled ?? 0;
    $("#rep-avg-wait").textContent = data.summary?.averageWaitTimeMinutes ?? 0;

    const serviceBody = $("#report-service-body");
    serviceBody.replaceChildren();
    if (!data.serviceActivity || data.serviceActivity.length === 0) {
      const emptyCell = cell("Service", "No service activity for selected filters.");
      emptyCell.colSpan = 8;
      emptyCell.className = "empty-queue";
      const tr = document.createElement("tr");
      tr.append(emptyCell);
      serviceBody.append(tr);
    } else {
      data.serviceActivity.forEach((s) => {
        const tr = document.createElement("tr");
        tr.append(
          cell("Service", s.serviceName),
          cell("Queues", s.totalQueues),
          cell("Participants", s.totalParticipants),
          cell("Served", s.usersServed),
          cell("Waiting", s.usersWaiting),
          cell("In service", s.usersInService),
          cell("Canceled", s.usersCanceled),
          cell("Avg wait (min)", s.averageWaitTimeMinutes)
        );
        serviceBody.append(tr);
      });
    }

    const historyBody = $("#report-history-body");
    historyBody.replaceChildren();
    if (!data.userHistory || data.userHistory.length === 0) {
      const emptyCell = cell("History", "No participation history for selected filters.");
      emptyCell.colSpan = 9;
      emptyCell.className = "empty-queue";
      const tr = document.createElement("tr");
      tr.append(emptyCell);
      historyBody.append(tr);
    } else {
      data.userHistory.forEach((h) => {
        const tr = document.createElement("tr");
        tr.append(
          cell("Entry", h.entryId),
          cell("User ID", h.userId),
          cell("Full name", h.fullName),
          cell("Service", h.serviceName),
          cell("Status", h.participationStatus),
          cell("Join time", h.joinTime || ""),
          cell("Service start", h.serviceStartedAt || ""),
          cell("Completed", h.serviceCompletedAt || h.servedTime || ""),
          cell("Wait (min)", h.waitTimeMinutes ?? "")
        );
        historyBody.append(tr);
      });
    }
  } catch (err) {
    if (msgEl) msgEl.textContent = `Network error loading report: ${err.message}`;
  }
});

$("#export-csv-btn")?.addEventListener("click", async () => {
  const msgEl = $("#report-message");
  const params = getReportQueryParams();
  params.set("format", "csv");

  try {
    const res = await fetch(`/api/admin/reports?${params.toString()}`);
    if (res.status === 401) window.location.replace("login_screen.html");
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      if (msgEl) msgEl.textContent = errBody.error || `Failed to export CSV (${res.status}).`;
      return;
    }

    const csvText = await res.text();
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "queuesmart-report.csv";
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    if (msgEl) msgEl.textContent = "Downloaded queuesmart-report.csv";
  } catch (err) {
    if (msgEl) msgEl.textContent = `Network error exporting CSV: ${err.message}`;
  }
});

refresh().catch(err => {
  $("#admin-summary").textContent = err.message;
  $("#call-next").disabled = true;
});
