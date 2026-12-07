const request = require("supertest");
const fs = require("fs");
const path = require("path");
const app = require("./app");
const db = require("./db");
const { hashSession } = require("./user_roles");
const adminToken = "a".repeat(64);
const userToken = "b".repeat(64);

const schemaSql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");

// Setup and teardown the in-memory database for testing
beforeAll((done) => {
    db.exec(schemaSql, (err) => {
        if (err) return done(err);

        db.serialize(() => {
            // Insert test data/users
            db.run(`INSERT INTO UserCredentials (user_id, email, password_hash, role) VALUES 
                ('admin1', 'admin@queuesmart.com', 'hash1', 'Administrator'),
                ('user1', 'alice@uh.edu', 'hash2', 'User'),
                ('user2', 'bob@uh.edu', 'hash3', 'User')`);

            db.run("INSERT INTO UserSession VALUES (?, 'admin1', ?), (?, 'user1', ?)",
                [hashSession(adminToken), Date.now() + 60000, hashSession(userToken), Date.now() + 60000]);

            db.run(`INSERT INTO UserProfile (user_id, full_name, email, phone) VALUES 
                ('user1', 'Alice Smith', 'alice@uh.edu', '555-0101'),
                ('user2', 'Bob Jones', 'bob@uh.edu', '555-0102')`);
            
            // Insert test data/services and queues
            db.run(`INSERT INTO Service (service_id, service_name, description, expected_duration, priority_level) VALUES 
                (1, 'Academic Advising', 'Degree planning', 15, 1),
                (2, 'Financial Aid', 'FAFSA & scholarships', 20, 2)`);

            db.run("DELETE FROM Queue");

            db.run(`INSERT INTO Queue (queue_id, service_id, status) VALUES 
                (10, 1, 'open'),
                (20, 2, 'open')`);

            // Insert test data/queue entries
            db.run(`INSERT INTO QueueEntry (entry_id, queue_id, user_id, position, join_time, served_time, status) VALUES 
                (1, 10, 'user1', 1, '2026-11-25 10:00:00', '2026-11-25 10:10:00', 'served'),
                (2, 20, 'user2', 1, '2026-11-28 11:00:00', '2026-11-28 11:20:00', 'served'),
                (3, 10, 'user2', 1, '2026-11-29 09:00:00', NULL, 'waiting')`, done);
        });
    });
});

afterAll((done) => {
    db.close(done);
});

describe("Admin Reporting API (GET /api/admin/reports)", () => {
    // Test cases for the reporting endpoint
    test("blocks unauthenticated users with 401", async () => {
        const res = await request(app).get("/api/admin/reports");
        expect(res.statusCode).toBe(401);
    });

    test("blocks non-admin users with 403", async () => {
        const res = await request(app)
            .get("/api/admin/reports")
            .set("Cookie", "queuesmart_session=" + userToken);
        expect(res.statusCode).toBe(403);
    });

    // Test cases for valid admin access and report generation
    test("returns full summary, service activity, and user history for Admin", async () => {
        const res = await request(app)
            .get("/api/admin/reports")
            .set("Cookie", "queuesmart_session=" + adminToken);
        
        expect(res.statusCode).toBe(200);
        expect(res.body.summary.totalEntries).toBe(3);
        expect(res.body.summary.totalServed).toBe(2);
        expect(res.body.summary.totalWaiting).toBe(1);
        expect(res.body.summary.averageWaitTimeMinutes).toBe(15);

        expect(res.body.serviceActivity.length).toBe(2);
        expect(res.body.userHistory.length).toBe(3);
        expect(res.body.userHistory[0]).toHaveProperty("fullName");
        expect(res.body.userHistory[0]).toHaveProperty("serviceName");
    });

    // Test cases for filtering reports by query parameters
    test("filters reports by serviceId", async () => {
        const res = await request(app)
            .get("/api/admin/reports?serviceId=1")
            .set("Cookie", "queuesmart_session=" + adminToken);

        expect(res.statusCode).toBe(200);
        expect(res.body.summary.totalEntries).toBe(2);
        expect(res.body.summary.totalServed).toBe(1);
        expect(res.body.summary.averageWaitTimeMinutes).toBe(10);
        expect(res.body.serviceActivity.length).toBe(1);
    });

    test("filters reports by startDate and endDate", async () => {
        const res = await request(app)
            .get("/api/admin/reports?startDate=2026-11-27&endDate=2026-11-30")
            .set("Cookie", "queuesmart_session=" + adminToken);

        expect(res.statusCode).toBe(200);
        expect(res.body.summary.totalEntries).toBe(2);
        expect(res.body.summary.totalServed).toBe(1);
        expect(res.body.summary.averageWaitTimeMinutes).toBe(20);
    });

    test("returns 400 for invalid filter parameters", async () => {
        const res = await request(app)
            .get("/api/admin/reports?startDate=2026-12-01&endDate=2026-11-01")
            .set("Cookie", "queuesmart_session=" + adminToken);

        expect(res.statusCode).toBe(400);
    });

    test("returns 400 for invalid query formats", async () => {
        const res1 = await request(app).get("/api/admin/reports?startDate=not-a-date").set("Cookie", "queuesmart_session=" + adminToken);
        expect(res1.statusCode).toBe(400);

        const res2 = await request(app).get("/api/admin/reports?endDate=not-a-date").set("Cookie", "queuesmart_session=" + adminToken);
        expect(res2.statusCode).toBe(400);

        const res3 = await request(app).get("/api/admin/reports?serviceId=abc").set("Cookie", "queuesmart_session=" + adminToken);
        expect(res3.statusCode).toBe(400);
    });

    test("exports report as CSV with headers and data for Admin", async () => {
        const res = await request(app)
            .get("/api/admin/reports?format=csv&serviceId=1")
            .set("Cookie", "queuesmart_session=" + adminToken);

        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("text/csv");
        expect(res.headers["content-disposition"]).toContain("queuesmart-report.csv");
        expect(res.text).toContain("SUMMARY");
        expect(res.text).toContain("SERVICE ACTIVITY");
        expect(res.text).toContain("USER PARTICIPATION HISTORY");
        expect(res.text).toContain("Academic Advising");
        expect(res.text).toContain("Alice Smith");
    });

});