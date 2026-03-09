const { Pool } = require('pg');
require('dotenv').config();

const dbUrl = process.env.DATABASE_URL ? process.env.DATABASE_URL.replace('?sslmode=require', '') : '';
const pool = new Pool({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false }
});

async function clearAllData() {
    try {
        console.log("⚠️  Clearing all attendance data...");

        await pool.query('DELETE FROM active_employees');
        console.log("✅ Cleared: active_employees");

        await pool.query('DELETE FROM attendance_logs');
        console.log("✅ Cleared: attendance_logs");

        await pool.query('DELETE FROM notifications');
        console.log("✅ Cleared: notifications");

        await pool.query('DELETE FROM leave_requests');
        console.log("✅ Cleared: leave_requests");

        console.log("\n🎉 All data wiped. Application is now fresh for testing!");
        process.exit(0);
    } catch (err) {
        console.error("❌ Error clearing data:", err.message);
        process.exit(1);
    }
}

clearAllData();
