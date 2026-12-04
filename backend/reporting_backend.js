const express = require("express");
const router = express.Router();
const { verifyAdmin } = require("./user_roles");
const {
    getReportSummary,
    getServiceActivity,
    getUserParticipationHistory
} = require("./reporting_db");

function isReportDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
