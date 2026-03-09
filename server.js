const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());
app.use(express.static('public'));

// Connection Pool to Supabase
const dbUrl = process.env.DATABASE_URL ? process.env.DATABASE_URL.replace('?sslmode=require', '') : '';
const pool = new Pool({
    connectionString: dbUrl,
    ssl: {
        rejectUnauthorized: false // TODO: Set to true in production with proper CA cert
    }
});

// --- Shared IP Validation Helper ---
function validateOrgNetwork(req) {
    const rawIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || req.ip;
    const clientIp = rawIp.replace(/^.*:/, ''); // Strip IPv6 prefix
    const orgIp = process.env.ORG_PUBLIC_IP ? process.env.ORG_PUBLIC_IP.trim() : '';
    const isLocal = clientIp === '127.0.0.1' || clientIp === '1' || clientIp.startsWith('192.168.');
    const isOrg = clientIp === orgIp || orgIp === '1.2.3.4' || isLocal;
    return { isOrg, clientIp, orgIp };
}

// Test connection immediately
pool.connect((err, client, release) => {
    if (err) {
        return console.error('CRITICAL: Could not connect to Supabase!', err.message);
    }
    console.log('✅ SUCCESS: Connected to Mumbai Supabase via Pooler!');

    // Auto-create heartbeat table if it doesn't exist
    client.query(`
        CREATE TABLE IF NOT EXISTS active_employees (
            employee_id VARCHAR(255) PRIMARY KEY,
            last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    `).catch(e => console.error("Error creating active_employees table", e));

    release();
});

// 1. TEST ROUTE
app.get('/', (req, res) => res.send('Attendance API is Running! 🚀'));

// 2. CHECK-IN ROUTE
app.post('/api/checkin', async (req, res) => {
    const { employee_id, employee_name } = req.body;

    // IP Validation
    const { isOrg, clientIp, orgIp } = validateOrgNetwork(req);
    if (!isOrg) {
        return res.status(403).json({ error: `Please connect to the Organization Wi-Fi to check in.\n\nYour IP: ${clientIp}\nExpected: ${orgIp}` });
    }

    try {
        // Duplicate Prevention: Check if already checked in today
        const existing = await pool.query(
            "SELECT status FROM attendance_logs WHERE employee_id = $1 AND DATE(check_in) = CURRENT_DATE ORDER BY check_in DESC LIMIT 1",
            [employee_id]
        );
        if (existing.rows.length > 0 && !existing.rows[0].status.includes('Checked Out')) {
            return res.status(200).json({ message: "Already checked in today!", status: "duplicate" });
        }

        const result = await pool.query(
            'INSERT INTO attendance_logs (employee_id, employee_name, status) VALUES ($1, $2, $3) RETURNING *',
            [employee_id, employee_name, 'Present']
        );
        res.status(201).json({ message: "Check-in successful!", data: result.rows[0] });
    } catch (err) {
        console.log("FULL ERROR DETAILS:", err);
        res.status(500).json({ error: err.message || "Unknown Database Error" });
    }
});

// 3. VIEW LOGS ROUTE (Secured & Admin Isolated)
app.get('/api/logs', async (req, res) => {
    const { employee_id } = req.query;

    if (!employee_id) {
        return res.status(400).json({ error: "Missing employee_id parameter." });
    }

    // Check if the requester is an admin
    const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
    const isAdmin = adminEmails.map(e => e.trim().toLowerCase()).includes(employee_id.toLowerCase());

    try {
        let result;
        if (isAdmin) {
            // Admin: See Everyone's Logs
            result = await pool.query('SELECT * FROM attendance_logs ORDER BY check_in DESC');
        } else {
            // Standard Employee: See ONLY Their Own Logs
            result = await pool.query('SELECT * FROM attendance_logs WHERE employee_id = $1 ORDER BY check_in DESC', [employee_id]);
        }
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 3.5 CHECK-OUT ROUTE
app.post('/api/checkout', async (req, res) => {
    const { employee_id, employee_name } = req.body;

    // IP Validation
    const { isOrg, clientIp, orgIp } = validateOrgNetwork(req);
    if (!isOrg) {
        return res.status(403).json({ error: `Please connect to the Organization Wi-Fi.\n\nYour IP: ${clientIp}\nExpected: ${orgIp}` });
    }

    try {
        // Duplicate Prevention: Check if already checked out today
        const existing = await pool.query(
            "SELECT status FROM attendance_logs WHERE employee_id = $1 AND DATE(check_in) = CURRENT_DATE ORDER BY check_in DESC LIMIT 1",
            [employee_id]
        );
        if (existing.rows.length > 0 && existing.rows[0].status.includes('Checked Out')) {
            return res.status(200).json({ message: "Already checked out today!", status: "duplicate" });
        }

        const result = await pool.query(
            'INSERT INTO attendance_logs (employee_id, employee_name, status) VALUES ($1, $2, $3) RETURNING *',
            [employee_id, employee_name, 'Checked Out']
        );
        res.status(201).json({ message: "Check-out successful!", data: result.rows[0] });
    } catch (err) {
        console.log("FULL ERROR DETAILS:", err);
        res.status(500).json({ error: err.message || "Unknown Database Error" });
    }
});

// 4. AUTO CHECK-IN ROUTE (Backend IP Resolution)
app.post('/api/auto-checkin', async (req, res) => {
    const { employee_id, employee_name } = req.body;

    // Read the true network IP connecting to Node.js directly
    const rawIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || req.ip;
    const clientIp = rawIp.replace(/^.*:/, ''); // Strip IPv6 prefix if present (e.g. ::ffff:192.168.x.x)

    const orgIp = process.env.ORG_PUBLIC_IP ? process.env.ORG_PUBLIC_IP.trim() : "";

    // For local dev, allow 127.0.0.1. In prod, strict match orgIp.
    const isLocalNetwork = clientIp === '127.0.0.1' || clientIp === '1' || clientIp.startsWith('192.168.');
    const isOrgNetwork = clientIp === orgIp || orgIp === "1.2.3.4" || isLocalNetwork;

    if (!isOrgNetwork) {
        return res.status(403).json({ error: "Network Mismatch. You must connect to the Organization Wi-Fi to check in." });
    }

    try {
        const checkResult = await pool.query(
            "SELECT * FROM attendance_logs WHERE employee_id = $1 AND DATE(check_in) = CURRENT_DATE ORDER BY check_in DESC",
            [employee_id]
        );

        if (checkResult.rows.length > 0 && !checkResult.rows[0].status.includes('Checked Out')) {
            return res.status(200).json({ message: "Already checked in!", status: "duplicate", network: "Wi-Fi Match" });
        }

        const result = await pool.query(
            'INSERT INTO attendance_logs (employee_id, employee_name, status) VALUES ($1, $2, $3) RETURNING *',
            [employee_id, employee_name, 'Present (Auto)']
        );
        res.status(201).json({ message: "Check-in successful! Organization Wi-Fi Detected.", data: result.rows[0], status: "success" });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4b. BREAK SYSTEM ROUTE
app.post('/api/break', async (req, res) => {
    const { employee_id, employee_name, action } = req.body;

    // IP Validation
    const { isOrg, clientIp, orgIp } = validateOrgNetwork(req);
    if (!isOrg) {
        return res.status(403).json({ error: `Please connect to the Organization Wi-Fi.\n\nYour IP: ${clientIp}\nExpected: ${orgIp}` });
    }

    try {
        const newStatus = action === 'start' ? 'On Break' : 'Present (Returned)';
        const result = await pool.query(
            'INSERT INTO attendance_logs (employee_id, employee_name, status) VALUES ($1, $2, $3) RETURNING *',
            [employee_id, employee_name, newStatus]
        );
        res.status(201).json({ message: `Successfully ${action === 'start' ? 'started break' : 'resumed shift'}!`, data: result.rows[0] });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 5. GET EMPLOYEE STATS & DASHBOARD DATA
app.get('/api/stats/:employee_id', async (req, res) => {
    const { employee_id } = req.params;
    try {
        // 1. Get most recent check-in
        const lastLoginResult = await pool.query(
            "SELECT check_in, status FROM attendance_logs WHERE employee_id = $1 ORDER BY check_in DESC LIMIT 1",
            [employee_id]
        );
        const lastLoginItem = lastLoginResult.rows[0];

        // 1.5 Get VERY FIRST check-in of TODAY
        let firstCheckInToday = null;
        if (lastLoginItem) {
            const firstResult = await pool.query(
                "SELECT check_in FROM attendance_logs WHERE employee_id = $1 AND DATE(check_in) = CURRENT_DATE ORDER BY check_in ASC LIMIT 1",
                [employee_id]
            );
            if (firstResult.rows.length > 0) {
                firstCheckInToday = firstResult.rows[0].check_in;
            }
        }

        // 2. Determine Fiscal Year Start (April 1st logic: if before April, use prev year's April)
        const today = new Date();
        const fiscalYearStart = today.getMonth() >= 3 // April (index 3) or later
            ? new Date(today.getFullYear(), 3, 1)   // April 1st of current year
            : new Date(today.getFullYear() - 1, 3, 1); // April 1st of previous year

        const fiscalMonth = fiscalYearStart.getMonth() + 1; // 1-indexed for SQL
        const fiscalYear = fiscalYearStart.getFullYear();

        // Count Total Unique Days Present since fiscal year start
        let presentQuery = "SELECT COUNT(DISTINCT DATE(check_in)) as present_days FROM attendance_logs WHERE employee_id = $1 AND DATE(check_in) >= MAKE_DATE($2, $3, 1)";
        const adjustedPresentResult = await pool.query(presentQuery, [employee_id, fiscalYear, fiscalMonth]);
        const presentDays = parseInt(adjustedPresentResult.rows[0].present_days) || 0;

        // 3. Calculate Leaves (Total Weekdays since fiscal start - Present Days)
        let weekdaysPassed = 0;
        let currentDate = new Date(fiscalYearStart);
        while (currentDate <= today) {
            const dayOfWeek = currentDate.getDay();
            if (dayOfWeek !== 0 && dayOfWeek !== 6) { // Not Sunday or Saturday
                weekdaysPassed++;
            }
            currentDate.setDate(currentDate.getDate() + 1);
        }

        const leavesTaken = Math.max(0, weekdaysPassed - presentDays);

        // 4. Determine Live Status & Admin Status
        let liveStatus = "Not Checked In";
        let isOnline = false;

        if (lastLoginItem) {
            const lastDate = new Date(lastLoginItem.check_in);
            if (lastDate.toDateString() === today.toDateString()) {
                if (lastLoginItem.status === "Checked Out" || lastLoginItem.status === "Checked Out (Auto)") {
                    liveStatus = "Checked Out";
                    isOnline = false;
                } else if (lastLoginItem.status === "On Break") {
                    liveStatus = "On Break";
                    isOnline = true;
                } else {
                    liveStatus = "Present Today";
                    isOnline = true;
                }
            } else {
                liveStatus = "Offline";
            }
        }

        const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
        const isAdmin = adminEmails.map(e => e.trim().toLowerCase()).includes(employee_id.toLowerCase());

        res.json({
            last_login: lastLoginItem ? lastLoginItem.check_in : null,
            first_check_in_today: firstCheckInToday,
            live_status: liveStatus,
            is_online: isOnline,
            is_admin: isAdmin,
            present_days: presentDays,
            leaves_taken: leavesTaken,
            working_days_passed: weekdaysPassed
        });

    } catch (err) {
        console.error("Dashboard Stats Error:", err);
        res.status(500).json({ error: "Failed to fetch stats" });
    }
});

// 6. ADMIN DASHBOARD STATS ROUTE
app.get('/api/admin/stats', async (req, res) => {
    const { employee_id } = req.query;
    if (!employee_id) return res.status(400).json({ error: "Missing employee_id" });

    const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
    const isAdmin = adminEmails.map(e => e.trim().toLowerCase()).includes(employee_id.toLowerCase());

    if (!isAdmin) {
        return res.status(403).json({ error: "Unauthorized access" });
    }

    try {
        const result = await pool.query(`
            SELECT DISTINCT ON (a.employee_id) 
                a.employee_id, 
                a.employee_name, 
                a.status, 
                a.check_in,
                ae.last_seen
            FROM attendance_logs a
            LEFT JOIN active_employees ae ON a.employee_id = ae.employee_id
            ORDER BY a.employee_id, a.check_in DESC;
        `);

        const employees = result.rows;
        let presentCount = 0;
        let offlineCount = 0;
        let checkedOutCount = 0;
        let breakCount = 0;
        const today = new Date();

        const processedList = employees.map(emp => {
            const lastDate = new Date(emp.check_in);
            let liveStatus = "Offline";

            if (lastDate.toDateString() === today.toDateString()) {
                if (emp.status === "Checked Out" || emp.status === "Checked Out (Auto)") {
                    liveStatus = "Checked Out";
                    checkedOutCount++;
                } else if (emp.status === "On Break") {
                    liveStatus = "On Break";
                    breakCount++;
                } else {
                    // Check if they are actually active via heartbeat
                    if (emp.last_seen) {
                        const lastSeenDate = new Date(emp.last_seen);
                        const twoMinsAgo = new Date(Date.now() - 2 * 60000); // 2 min threshold for demo
                        if (lastSeenDate >= twoMinsAgo) {
                            liveStatus = "Present Today";
                            presentCount++;
                        } else {
                            // Heartbeat died, but cron hasn't checked them out yet
                            liveStatus = "Offline";
                            offlineCount++;
                        }
                    } else {
                        // Checked in today but no heartbeat (maybe closed tab instantly)
                        liveStatus = "Offline";
                        offlineCount++;
                    }
                }
            } else {
                offlineCount++;
            }

            const isEmpAdmin = adminEmails.map(e => e.trim().toLowerCase()).includes(emp.employee_id.toLowerCase());

            return {
                ...emp,
                live_status: liveStatus,
                role: isEmpAdmin ? 'Admin' : 'Employee'
            };
        });

        processedList.sort((a, b) => {
            const statusWeight = { "Present Today": 1, "On Break": 2, "Checked Out": 3, "Offline": 4 };
            return (statusWeight[a.live_status] || 99) - (statusWeight[b.live_status] || 99);
        });

        res.json({
            summary: {
                present: presentCount + breakCount,
                offline: offlineCount,
                checked_out: checkedOutCount,
                on_break: breakCount,
                total: employees.length
            },
            employees: processedList
        });

    } catch (err) {
        console.error("Admin Stats Error:", err);
        res.status(500).json({ error: "Failed to fetch admin stats" });
    }
});

// 6.5 ADMIN EMPLOYEE REPORT ROUTE
app.get('/api/admin/report', async (req, res) => {
    const { admin_id, target_employee_id, month, year } = req.query;

    if (!admin_id || !target_employee_id || !month || !year) {
        return res.status(400).json({ error: "Missing required parameters" });
    }

    const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
    const isAdmin = adminEmails.map(e => e.trim().toLowerCase()).includes(admin_id.toLowerCase());

    if (!isAdmin) {
        return res.status(403).json({ error: "Unauthorized access" });
    }

    try {
        const result = await pool.query(`
            SELECT check_in, status 
            FROM attendance_logs
            WHERE employee_id = $1 
              AND EXTRACT(MONTH FROM check_in) = $2 
              AND EXTRACT(YEAR FROM check_in) = $3
            ORDER BY check_in ASC
        `, [target_employee_id, parseInt(month), parseInt(year)]);

        res.json(result.rows);
    } catch (err) {
        console.error("Admin Report Error:", err);
        res.status(500).json({ error: "Failed to fetch monthly report" });
    }
});

// 7. HEARTBEAT ROUTE
app.post('/api/heartbeat', async (req, res) => {
    const { employee_id } = req.body;
    if (!employee_id) return res.status(400).json({ error: "Missing employee_id" });

    try {
        await pool.query(`
            INSERT INTO active_employees (employee_id, last_seen) 
            VALUES ($1, CURRENT_TIMESTAMP) 
            ON CONFLICT (employee_id) 
            DO UPDATE SET last_seen = CURRENT_TIMESTAMP;
        `, [employee_id]);
        res.json({ success: true });
    } catch (err) {
        console.error("Heartbeat Error:", err);
        res.status(500).json({ error: "Failed to log heartbeat" });
    }
});

// 8. AUTO-CHECKOUT CRON JOB (Runs every 1 minute)
setInterval(async () => {
    try {
        // Find users whose last_seen is older than 2 minutes LIMIT FOR DEMO PURPOSES
        const staleResult = await pool.query(`
            SELECT employee_id FROM active_employees
            WHERE last_seen < NOW() - INTERVAL '2 minutes'
        `);

        for (const row of staleResult.rows) {
            const empId = row.employee_id;

            // Check if their most recent log today is "Present"
            const recentLog = await pool.query(`
                SELECT status, employee_name FROM attendance_logs 
                WHERE employee_id = $1 AND DATE(check_in) = CURRENT_DATE
                ORDER BY check_in DESC LIMIT 1
            `, [empId]);

            if (recentLog.rows.length > 0 && recentLog.rows[0].status.includes('Present')) {
                const empName = recentLog.rows[0].employee_name;
                await pool.query(
                    'INSERT INTO attendance_logs (employee_id, employee_name, status) VALUES ($1, $2, $3)',
                    [empId, empName, 'Checked Out (Auto)']
                );
                console.log(`[CRON] Auto-checked out ${empName} due to heartbeat timeout.`);
            }
            // Remove them from active tracking
            await pool.query('DELETE FROM active_employees WHERE employee_id = $1', [empId]);
        }
    } catch (err) {
        console.error("Cron Job Error:", err);
    }
}, 60 * 1000);

// 8.5 DELETE ATTENDANCE LOG (Admin: any, Employee: own only)
app.delete('/api/logs/:id', async (req, res) => {
    const { id } = req.params;
    const { employee_id } = req.body;

    if (!employee_id) return res.status(400).json({ error: 'Missing employee_id' });

    const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
    const isAdmin = adminEmails.map(e => e.trim().toLowerCase()).includes(employee_id.toLowerCase());

    try {
        // Check the log exists
        const logResult = await pool.query('SELECT * FROM attendance_logs WHERE id = $1', [id]);
        if (logResult.rows.length === 0) return res.status(404).json({ error: 'Log not found' });

        const log = logResult.rows[0];

        // If not admin, only allow deleting own log
        if (!isAdmin && log.employee_id !== employee_id) {
            return res.status(403).json({ error: 'Cannot delete another user\'s log' });
        }

        await pool.query('DELETE FROM attendance_logs WHERE id = $1', [id]);
        res.json({ message: 'Log deleted successfully.' });
    } catch (err) {
        console.error('Delete Log Error:', err);
        res.status(500).json({ error: err.message });
    }
});

// === LEAVE SYSTEM ROUTES ===

// 9. SUBMIT LEAVE REQUEST (Employee)
app.post('/api/leave/request', async (req, res) => {
    const { employee_id, employee_name, reason, dates } = req.body;
    if (!employee_id || !dates || dates.length === 0) {
        return res.status(400).json({ error: 'Missing required fields.' });
    }

    const datesString = Array.isArray(dates) ? dates.join(', ') : dates;

    try {
        // 1. Create the leave request record
        const leaveResult = await pool.query(
            'INSERT INTO leave_requests (employee_id, employee_name, reason, dates, status) VALUES ($1, $2, $3, $4, $5) RETURNING *',
            [employee_id, employee_name, reason || '', datesString, 'Pending']
        );
        const leaveRequest = leaveResult.rows[0];

        // 2. Notify ALL Admins
        const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
        for (const adminEmail of adminEmails) {
            await pool.query(
                `INSERT INTO notifications (employee_id, title, message, type, metadata) VALUES ($1, $2, $3, $4, $5)`,
                [
                    adminEmail.trim(),
                    `Leave Request from ${employee_name}`,
                    `${employee_name} has requested leave for: ${datesString}. Reason: ${reason || 'Not specified'}.`,
                    'leave_request',
                    JSON.stringify({ leave_request_id: leaveRequest.id, requester_id: employee_id, requester_name: employee_name, dates: datesString })
                ]
            );
        }

        res.status(201).json({ message: 'Leave request submitted successfully!', data: leaveRequest });
    } catch (err) {
        console.error('Leave Request Error:', err);
        res.status(500).json({ error: err.message });
    }
});

// 10. GET NOTIFICATIONS FOR USER
app.get('/api/notifications/:employee_id', async (req, res) => {
    const { employee_id } = req.params;
    try {
        const result = await pool.query(
            'SELECT * FROM notifications WHERE employee_id = $1 ORDER BY created_at DESC LIMIT 50',
            [employee_id]
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 11. ADMIN: ACCEPT or REJECT leave request
app.post('/api/notifications/action', async (req, res) => {
    const { notification_id, action, admin_id } = req.body; // action: 'accept' or 'reject'
    if (!notification_id || !action || !admin_id) {
        return res.status(400).json({ error: 'Missing fields' });
    }

    // Verify the caller is an Admin
    const adminEmails = process.env.ADMIN_EMAILS ? process.env.ADMIN_EMAILS.split(',') : [];
    if (!adminEmails.map(e => e.trim().toLowerCase()).includes(admin_id.toLowerCase())) {
        return res.status(403).json({ error: 'Unauthorized' });
    }

    try {
        // 1. Get the notification and its metadata
        const notifResult = await pool.query('SELECT * FROM notifications WHERE id = $1', [notification_id]);
        if (notifResult.rows.length === 0) return res.status(404).json({ error: 'Notification not found' });

        const notif = notifResult.rows[0];
        const meta = notif.metadata || {};
        const leaveRequestId = meta.leave_request_id;
        const requesterId = meta.requester_id;
        const requesterName = meta.requester_name;
        const dates = meta.dates;

        const newStatus = action === 'accept' ? 'Approved' : 'Rejected';
        const actionIcon = action === 'accept' ? '✅' : '❌';

        // 2. Update the leave request status in the leave_requests table
        if (leaveRequestId) {
            await pool.query('UPDATE leave_requests SET status = $1 WHERE id = $2', [newStatus, leaveRequestId]);
        }

        // 3. Mark original admin notification as read
        await pool.query('UPDATE notifications SET is_read = TRUE WHERE id = $1', [notification_id]);

        // 4. Send a new notification to the Employee with the result
        await pool.query(
            `INSERT INTO notifications (employee_id, title, message, type, metadata) VALUES ($1, $2, $3, $4, $5)`,
            [
                requesterId,
                `Leave Request ${newStatus} ${actionIcon}`,
                `Your leave request for dates: ${dates} has been ${newStatus.toLowerCase()} by the Admin.`,
                'leave_result',
                JSON.stringify({ leave_request_id: leaveRequestId, status: newStatus })
            ]
        );

        res.json({ message: `Leave request ${newStatus.toLowerCase()} successfully.` });
    } catch (err) {
        console.error('Action Error:', err);
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, '0.0.0.0', () => console.log(`Server started on port ${PORT} (0.0.0.0 bindings active)`));
