# 🏢 Employee Attendance System (PWA & APK)

A robust, modern, and highly secure Employee Attendance Management System. This project features a **Progressive Web App (PWA)** that can also be compiled into a **Native Android APK** using Capacitor.

## 🚀 Key Features

### 🔐 Multi-Layer Authentication
- **Google Sign-In**: Secure employee login using Google Identity Services.
- **Admin Access**: Automatic admin role detection based on configurable email addresses.

### 📍 Dual-Verification Attendance
- **Network-Based (Wi-Fi)**: Attendance (Check-In, Check-Out, and Breaks) is strictly restricted to the **Organization's Wi-Fi network**.
- **Geofencing**: Background GPS tracking for the native APK to trigger auto-check-in when entering the office radius.
- **Duplicate Prevention**: intelligent logic to prevent multiple check-ins or check-outs on the same day.

### 📊 Advanced Dashboard
- **Live Status**: Real-time tracking of employees (Present, On Break, Offline).
- **Shift Tracking**: 9-hour shift progress bar with ETA calculation.
- **Data Export**: Professional formatting for attendance reports in `.xls` (HTML-based Table) and CSV.
- **Leave Management**: Fully automated leave tracking and approval system with real-time notifications.

### 📱 Superior UX/Performance
- **Pull-to-Refresh**: Native-feeling gesture to refresh dashboard data.
- **Offline Support**: Service Worker (v2) with **Stale-While-Revalidate** caching for instant loading and offline availability.
- **Responsive Design**: Premium, mobile-first UI built with Tailwind CSS.

---

## 🛠️ Tech Stack

- **Backend**: Node.js, Express.js
- **Database**: PostgreSQL (hosted on Supabase)
- **Frontend**: Vanilla JavaScript (ES6+), Tailwind CSS, HTML5
- **Mobile**: Capacitor (Cross-platform bridge)
- **APIs**: Google Identity Services, Chart.js

---

## ⚙️ Installation & Setup

### 1. Prerequisites
- Node.js (v18+)
- PostgreSQL Database (Supabase recommended)
- Git

### 2. Clone the Repository
```bash
git clone https://github.com/Ganesh222859/Employee-Attendance-System.git
cd Employee-Attendance-System
```

### 3. Install Dependencies
```bash
npm install
```

### 4. Environment Variables
Create a `.env` file in the root directory:
```env
PORT=5000
DATABASE_URL=your_postgresql_connection_string
ADMIN_EMAILS=admin1@gmail.com,admin2@gmail.com
ORG_PUBLIC_IP=your_office_public_ip
```

### 5. Database Setup
Run the setup script to create necessary tables:
```bash
node setup_db.js
```

### 6. Run the Application
```bash
npm run dev
```

---

## 📁 Project Structure
```text
├── android/            # Android Studio project for APK
├── public/             # Frontend assets (HTML, CSS, JS, SW)
├── server.js           # Express API server
├── setup_db.js         # Initial database schema setup
├── .gitignore          # Excludes secrets (env, node_modules)
└── package.json        # Dependencies & scripts
```

## 📜 License
This project is licensed under the ISC License.
