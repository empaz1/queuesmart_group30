const express = require("express");
const router = express.Router();
const { verifyAdmin } = require("./user_roles");
const {
    getReportSummary,
    getServiceActivity,
    getUserParticipationHistory
} = require("./reporting_db");
const { createObjectCsvStringifier } = require("csv-writer");

function isReportDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function escapeCsvFormulas(record) {
    return Object.fromEntries(Object.entries(record).map(([key, value]) => [
        key, typeof value === "string" && /^(?:\s*[=+\-@]|[\t\r\n])/.test(value) ? "'" + value : value
    ]));
}

function formatReportAsCsv(report) {
    const summaryCsv = createObjectCsvStringifier({
        recordDelimiter: "\r\n",
        header: [
            { id: "totalEntries", title: "totalEntries" },
            { id: "totalServed", title: "totalServed" },
            { id: "totalWaiting", title: "totalWaiting" },
            { id: "totalInService", title: "totalInService" },
            { id: "totalCanceled", title: "totalCanceled" },
            { id: "averageWaitTimeMinutes", title: "averageWaitTimeMinutes" }
        ]
    });

    const serviceCsv = createObjectCsvStringifier({
        recordDelimiter: "\r\n",
        header: [
            { id: "serviceId", title: "serviceId" },
            { id: "serviceName", title: "serviceName" },
            { id: "totalQueues", title: "totalQueues" },
            { id: "totalParticipants", title: "totalParticipants" },
            { id: "usersServed", title: "usersServed" },
            { id: "usersWaiting", title: "usersWaiting" },
            { id: "usersInService", title: "usersInService" },
            { id: "usersCanceled", title: "usersCanceled" },
            { id: "averageWaitTimeMinutes", title: "averageWaitTimeMinutes" }
        ]
    });

    const historyCsv = createObjectCsvStringifier({
        recordDelimiter: "\r\n",
        header: [
            { id: "entryId", title: "entryId" },
            { id: "userId", title: "userId" },
            { id: "fullName", title: "fullName" },
            { id: "email", title: "email" },
            { id: "serviceName", title: "serviceName" },
            { id: "queueId", title: "queueId" },
            { id: "position", title: "position" },
            { id: "participationStatus", title: "participationStatus" },
            { id: "joinTime", title: "joinTime" },
            { id: "servedTime", title: "servedTime" },
            { id: "serviceStartedAt", title: "serviceStartedAt" },
            { id: "serviceCompletedAt", title: "serviceCompletedAt" },
            { id: "waitTimeMinutes", title: "waitTimeMinutes" }
        ]
    });

    const s = report.summary || {};
    const summaryBlock =
        "SUMMARY\r\n" +
        summaryCsv.getHeaderString() +
        summaryCsv.stringifyRecords([{
            totalEntries: s.totalEntries ?? 0,
            totalServed: s.totalServed ?? 0,
            totalWaiting: s.totalWaiting ?? 0,
            totalInService: s.totalInService ?? 0,
            totalCanceled: s.totalCanceled ?? 0,
            averageWaitTimeMinutes: s.averageWaitTimeMinutes ?? 0
        }]);

    const serviceRows = report.serviceActivity.map(escapeCsvFormulas);
    const serviceBlock =
        "SERVICE ACTIVITY\r\n" +
        serviceCsv.getHeaderString() +
        (serviceRows.length ? serviceCsv.stringifyRecords(serviceRows) : "");

    const historyRows = report.userHistory.map(row => escapeCsvFormulas({
        ...row,
        servedTime: row.servedTime || "",
        waitTimeMinutes: row.waitTimeMinutes ?? ""
    }));
    const historyBlock =
        "USER PARTICIPATION HISTORY\r\n" +
        historyCsv.getHeaderString() +
        (historyRows.length ? historyCsv.stringifyRecords(historyRows) : "");

    return [summaryBlock, serviceBlock, historyBlock].join("\r\n");
}

// GET /api/admin/reports
// Returns a comprehensive report including summary, service activity, and user participation history
router.get("/", verifyAdmin, (req, res) => {
    const { startDate, endDate, serviceId } = req.query;

    // Validate query parameters
    if (startDate !== undefined && !isReportDate(startDate)) {
        return res.status(400).json({ error: "Invalid startDate format. Use YYYY-MM-DD." });
    }
    if (endDate !== undefined && !isReportDate(endDate)) {
        return res.status(400).json({ error: "Invalid endDate format. Use YYYY-MM-DD." });
    }
    if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
        return res.status(400).json({ error: "startDate cannot be after endDate." });
    }
    if (serviceId !== undefined && (typeof serviceId !== "string" ||
        !/^\d+$/.test(serviceId) || !Number.isSafeInteger(Number(serviceId)) || Number(serviceId) < 1)) {
        return res.status(400).json({ error: "serviceId must be a valid number." });
    }

    const filters = {
        startDate: startDate || null,
        endDate: endDate || null,
        serviceId: serviceId ? Number(serviceId) : null
    };

    // Generate the report summary, service activity, and user participation history
    getReportSummary(filters, (err, summary) => {
        if (err) {
            console.error("Summary Error:", err.message);
            return res.status(500).json({ error: "Database error generating report summary." });
        }

        getServiceActivity(filters, (err, serviceActivity) => {
            if (err) {
                console.error("Service Activity Error:", err.message);
                return res.status(500).json({ error: "Database error fetching service activity." });
            }

            getUserParticipationHistory(filters, (err, userHistory) => {
                if (err) {
                    console.error("User History Error:", err.message);
                    return res.status(500).json({ error: "Database error fetching user queue history." });
                }

                const report = {
                    generatedAt: new Date().toISOString(),
                    filters,
                    summary,
                    serviceActivity,
                    userHistory
                };
                if (req.query.format === "csv") {
                    return res.attachment("queuesmart-report.csv").type("text/csv")
                        .set("Cache-Control", "no-store").send(formatReportAsCsv(report));
                }
                res.json(report);
            });
        });
    });
});

module.exports = router;
