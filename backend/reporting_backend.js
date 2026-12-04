const express = require("express");
const router = express.Router();
const { verifyAdmin } = require("./user_roles");
const {
    getReportSummary,
    getServiceActivity,
    getUserParticipationHistory
} = require("./reporting_db");
const { createObjectCsvStringifier } = require("csv-writer");

// GET /api/admin/reports
// Returns a comprehensive report including summary, service activity, and user participation history

function formatReportAsCsv(report) {
    const summaryCsv = createObjectCsvStringifier({
        header: [
            { id: "totalEntries", title: "totalEntries" },
            { id: "totalServed", title: "totalServed" },
            { id: "totalWaiting", title: "totalWaiting" },
            { id: "totalCanceled", title: "totalCanceled" },
            { id: "averageWaitTimeMinutes", title: "averageWaitTimeMinutes" }
        ]
    });

    const serviceCsv = createObjectCsvStringifier({
        header: [
            { id: "serviceId", title: "serviceId" },
            { id: "serviceName", title: "serviceName" },
            { id: "totalQueues", title: "totalQueues" },
            { id: "totalParticipants", title: "totalParticipants" },
            { id: "usersServed", title: "usersServed" },
            { id: "usersWaiting", title: "usersWaiting" },
            { id: "usersCanceled", title: "usersCanceled" },
            { id: "averageWaitTimeMinutes", title: "averageWaitTimeMinutes" }
        ]
    });

    const historyCsv = createObjectCsvStringifier({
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
            { id: "waitTimeMinutes", title: "waitTimeMinutes" }
        ]
    });

    const s = report.summary || {};
    const summaryBlock =
        "SUMMARY\n" +
        summaryCsv.getHeaderString() +
        summaryCsv.stringifyRecords([{
            totalEntries: s.totalEntries ?? 0,
            totalServed: s.totalServed ?? 0,
            totalWaiting: s.totalWaiting ?? 0,
            totalCanceled: s.totalCanceled ?? 0,
            averageWaitTimeMinutes: s.averageWaitTimeMinutes ?? 0
        }]);

    const serviceRows = report.serviceActivity || [];
    const serviceBlock =
        "SERVICE ACTIVITY\n" +
        serviceCsv.getHeaderString() +
        (serviceRows.length ? serviceCsv.stringifyRecords(serviceRows) : "");

    const historyRows = (report.userHistory || []).map((row) => ({
        ...row,
        servedTime: row.servedTime || "",
        waitTimeMinutes: row.waitTimeMinutes ?? ""
    }));
    const historyBlock =
        "USER PARTICIPATION HISTORY\n" +
        historyCsv.getHeaderString() +
        (historyRows.length ? historyCsv.stringifyRecords(historyRows) : "");

    return [summaryBlock, serviceBlock, historyBlock].join("\n");

}

router.get("/", verifyAdmin, (req, res) => {
    const { startDate, endDate, serviceId } = req.query;

    // Validate query parameters
    if (startDate && isNaN(Date.parse(startDate))) {
        return res.status(400).json({ error: "Invalid startDate format. Use YYYY-MM-DD." });
    }
    if (endDate && isNaN(Date.parse(endDate))) {
        return res.status(400).json({ error: "Invalid endDate format. Use YYYY-MM-DD." });
    }
    if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
        return res.status(400).json({ error: "startDate cannot be after endDate." });
    }
    if (serviceId && isNaN(Number(serviceId))) {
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
            return res.status(500).json({ error: "Database error generating report summary.", details: err.message });
        }

        getServiceActivity(filters, (err, serviceActivity) => {
            if (err) {
                console.error("Service Activity Error:", err.message);
                return res.status(500).json({ error: "Database error fetching service activity.", details: err.message });
            }

            getUserParticipationHistory(filters, (err, userHistory) => {
                if (err) {
                    console.error("User History Error:", err.message);
                    return res.status(500).json({ error: "Database error fetching user queue history.", details: err.message });
                
                }
                
                const payload = {
                    generatedAt: new Date().toISOString(),
                    filters,
                    summary,
                    serviceActivity,
                    userHistory
                };

                if (req.query.format === "csv") {
                    const csvOutput = formatReportAsCsv(payload);
                    res.setHeader("Content-Type", "text/csv; charset=utf-8");
                    res.setHeader("Content-Disposition", 'attachment; filename="queuesmart-report.csv"');
                    return res.status(200).send(csvOutput);
                }
            
                // Return the complete report as a JSON response
                return res.status(200).json({
                    generatedAt: new Date().toISOString(),
                    filters,
                    summary,
                    serviceActivity,
                    userHistory
                });
            });
        });
    });
});

module.exports = router;
