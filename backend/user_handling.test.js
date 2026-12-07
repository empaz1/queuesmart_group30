const { verifyAdmin} = require("./user_roles");
const db = require("./db");

jest.mock("./db", () => ({
    get: jest.fn()
}));

describe("User Handling, verifyAdmin Tests", () => {
    let req, res, next;

    beforeEach(() => {
        req = {headers: {}, body: {} };
        res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };
        next = jest.fn();
        jest.clearAllMocks();
    });

    test("returns 401 when no user id is provided", () => {
        verifyAdmin(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({ error: "Authentication required." });
        expect(next).not.toHaveBeenCalled();
    });

    test("returns 401 when the session does not exist", () => {
        req.headers.cookie = "queuesmart_session=" + "a".repeat(64);

        db.get.mockImplementation((query, params, callback) => callback(null, undefined));

        verifyAdmin(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({ error: "Authentication required." });
        expect(next).not.toHaveBeenCalled();
    });

     test("returns 403 when user is not Admin", () => {
        req.headers.cookie = "queuesmart_session=" + "b".repeat(64);

        db.get.mockImplementation((query, params, callback) => {
             callback(null,{user_id: "regular-user-uuid", role: "User" });
        });

        verifyAdmin(req, res, next);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({ error: "Administrator access required." });
        expect(next).not.toHaveBeenCalled();
    });

    test("when attaches user when user is Admin", () => {
        req.headers.cookie = "queuesmart_session=" + "c".repeat(64);
        const adminUser = { user_id: "admin-user-uuid", role: "Administrator" };

        db.get.mockImplementation((query, params, callback) => {
             callback(null, adminUser);
        });

        verifyAdmin(req, res, next);
        expect(next).toHaveBeenCalled();
        expect(req.user).toEqual(adminUser);
    });

    test("returns 500 when there is a database error", () => {
        req.headers.cookie = "queuesmart_session=" + "d".repeat(64);

        db.get.mockImplementation((query, params, callback) => {
            callback(new Error("Database connection failed"), null);
        });

        verifyAdmin(req, res, next);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ error: "Database error verifying session." });
        expect(next).not.toHaveBeenCalled();
    });
});