// --- Native Mobile Capacitor Plugins ---
let Capacitor, Geolocation, Network;
const API_BASE = ''; // Same-origin: works on any network/deployment

document.addEventListener('DOMContentLoaded', async () => {
    // Attempt to load Capacitor if we are running in the Native App
    try {
        if (window.Capacitor) {
            Capacitor = window.Capacitor;
            Geolocation = Capacitor.Plugins.Geolocation;
            Network = Capacitor.Plugins.Network;
            console.log("Running in Native Mobile Wrapper");
        }
    } catch (e) {
        console.warn("Not running in Native Capacitor App");
    }

    // --- Elements ---
    const loginView = document.getElementById('loginView');
    const appContainer = document.getElementById('appContainer');
    const logoutBtn = document.getElementById('logoutBtn');
    const navCheckIn = document.querySelector('[data-tab="checkin-tab"]');

    const tabBtns = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    const checkInForm = document.getElementById('checkInForm');
    const inputEmpId = document.getElementById('employee_id');
    const inputEmpName = document.getElementById('employee_name');
    const submitBtn = document.getElementById('submitBtn');
    const btnText = submitBtn.querySelector('.btn-text');
    const spinner = submitBtn.querySelector('.spinner');

    const toast = document.getElementById('toast');
    const toastIcon = toast.querySelector('.toast-icon');
    const toastMessage = toast.querySelector('.toast-message');

    const refreshBtn = document.getElementById('refreshBtn');
    const logsList = document.getElementById('logsList');
    const logsLoader = document.getElementById('logsLoader');
    const emptyState = document.getElementById('emptyState');

    const dashName = document.getElementById('dashName');
    const dashLiveStatus = document.getElementById('dashLiveStatus');
    const dashLastLogin = document.getElementById('dashLastLogin');
    const dashTotalPresent = document.getElementById('dashTotalPresent');
    const dashTotalLeaves = document.getElementById('dashTotalLeaves');

    let currentUser = null;
    let currentIP = null;

    // --- Authentication & Initialization ---
    checkExistingSession();

    function checkExistingSession() {
        const savedUser = localStorage.getItem('attendance_user');
        if (savedUser) {
            currentUser = JSON.parse(savedUser);
            showDashboard();
        }
    }

    // Google Sign-In Callback (Global function needed by Google script)
    window.handleCredentialResponse = (response) => {
        try {
            // Decode the JWT token manually
            const base64Url = response.credential.split('.')[1];
            const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
            const jsonPayload = decodeURIComponent(atob(base64).split('').map(function (c) {
                return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
            }).join(''));

            const payload = JSON.parse(jsonPayload);

            currentUser = {
                id: payload.email,
                name: payload.name,
                picture: payload.picture
            };

            localStorage.setItem('attendance_user', JSON.stringify(currentUser));
            showDashboard();
        } catch (err) {
            console.error("Failed to decode Google Token", err);
            alert("Login Failed. Please try again.");
        }
    };

    // Employee Demo Bypass
    const demoLoginBtn = document.getElementById('demoLoginBtn');
    if (demoLoginBtn) {
        demoLoginBtn.addEventListener('click', (e) => {
            e.preventDefault();
            currentUser = { id: "employee@company.com", name: "Demo Employee" };
            localStorage.setItem('attendance_user', JSON.stringify(currentUser));
            showDashboard();
        });
    }

    logoutBtn.addEventListener('click', () => {
        localStorage.removeItem('attendance_user');
        currentUser = null;
        if (heartbeatInterval) clearInterval(heartbeatInterval);
        if (shiftInterval) clearInterval(shiftInterval);
        appContainer.classList.add('class-hidden');
        loginView.classList.remove('class-hidden');
    });

    // --- Dashboard Flow ---
    async function showDashboard() {
        loginView.classList.add('class-hidden');
        appContainer.classList.remove('class-hidden');

        // Instantly hydrate UI from localStorage (no API wait)
        if (currentUser) {
            dashName.textContent = currentUser.name;
            if (dashLiveStatus) {
                dashLiveStatus.textContent = 'Loading...';
                dashLiveStatus.className = 'text-sm font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-500 flex items-center gap-1';
            }

            // Set avatar immediately
            const avatarEl = document.getElementById('userAvatar');
            if (avatarEl) {
                if (currentUser.picture) {
                    avatarEl.style.backgroundImage = `url("${currentUser.picture}")`;
                } else {
                    const safeName = encodeURIComponent(currentUser.name);
                    avatarEl.style.backgroundImage = `url("https://ui-avatars.com/api/?name=${safeName}&background=1c59f2&color=fff&size=128")`;
                }
            }
        }

        // Auto-fill form fields if they exist (Legacy)
        if (inputEmpId) inputEmpId.value = currentUser.id;
        if (inputEmpName) inputEmpName.value = currentUser.name;

        startHeartbeat();

        // Ensure Check-In tab is active
        navCheckIn.click();

        // 1. Fetch live stats from db
        const currentData = await fetchDashboardStats();

        // 2. Attempt Auto Check-In (No IP fetching needed, backend does it instantly)
        if (currentData && (currentData.live_status === 'Offline' || currentData.live_status === 'Not Checked In' || currentData.live_status === 'Checked Out')) {
            await triggerAutoCheckIn();
            await fetchDashboardStats(); // Refresh dashboard to show the new "Present Today" status
        }

        // 3. Start Background Native Geofence (If running as an APK)
        startGeofenceTracker();
    }

    async function triggerAutoCheckIn() {
        showToast('success', 'Verifying Network & Auto Check-in...');
        try {
            const response = await fetch(`${API_BASE}/api/auto-checkin`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employee_id: currentUser.id,
                    employee_name: currentUser.name
                })
            });

            const data = await response.json();

            if (response.ok) {
                if (data.status === 'duplicate') {
                    showToast('success', 'Already checked in today via Wi-Fi!');
                } else {
                    showToast('success', 'Auto Check-in Successful (Org Wi-Fi Detected)!');
                }
            } else {
                // Not on the right Wi-Fi
                showToast('error', data.error || 'Offsite Network. Manual check-in required.');
            }
        } catch (error) {
            console.error('Auto Check-in Error:', error);
            showToast('error', 'Auto check-in failed. Please use manual button.');
        }
    }

    // --- Native App: Background Geofencing ---
    async function startGeofenceTracker() {
        if (!Geolocation || !Network) return; // Only run if on Native App

        try {
            // Request OS permissions for Location
            const permissions = await Geolocation.requestPermissions();
            if (permissions.location !== 'granted') {
                showToast('error', 'Location permission denied. Auto-CheckIn disabled.');
                return;
            }

            // Office Coordinates (Replace with actual office GPS)
            const officeLat = 40.7128; // Example: NYC
            const officeLng = -74.0060;
            const geofenceRadius = 0.05; // ~50 Meters

            // Start silently watching the phone's GPS in the background
            Geolocation.watchPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }, async (position, err) => {
                if (err) return console.error('Geofence tracking error:', err);
                if (!position || !currentUser) return;

                // Did they cross the invisible 50m line?
                const isWithinRadius = Math.abs(position.coords.latitude - officeLat) < geofenceRadius &&
                    Math.abs(position.coords.longitude - officeLng) < geofenceRadius;

                if (isWithinRadius) {
                    // They arrived! But are they connected to the secure Wi-Fi?
                    const networkStatus = await Network.getStatus();

                    if (networkStatus.connected && networkStatus.connectionType === 'wifi') {
                        // The user is physically at the office AND on Wi-Fi. (Dual Authentication)
                        // Trigger the check-in silently!
                        console.log("Geofence Breached! Wi-Fi Verified! Firing Check-In.");
                        if (dashLiveStatus && (dashLiveStatus.innerText.includes('Offline') || dashLiveStatus.innerText.includes('Checking'))) {
                            await triggerAutoCheckIn();
                        }
                    } else {
                        console.warn("Geofence Breached, but NOT on Office Wi-Fi. Rejecting Check-In (Spoof attempt or wrong network).");
                    }
                }
            });

        } catch (error) {
            console.error('Error starting Geofence:', error);
        }
    }

    // --- Advanced Dashboard Logic ---
    let performanceChart;
    let shiftInterval;
    let heartbeatInterval;

    function startHeartbeat() {
        if (heartbeatInterval) clearInterval(heartbeatInterval);
        heartbeatInterval = setInterval(async () => {
            if (currentUser) {
                try {
                    await fetch(`${API_BASE}/api/heartbeat`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ employee_id: currentUser.id })
                    });
                } catch (e) {
                    console.error("Heartbeat ping failed", e);
                }
            }
        }, 60000); // Ping every 60 Seconds
    }

    async function fetchDashboardStats() {
        if (!currentUser) return;

        try {
            const response = await fetch(`${API_BASE}/api/stats/${currentUser.id}`);
            const data = await response.json();

            if (response.ok) {
                const adminBtn = document.getElementById('adminPortalBtn');
                const checkoutBtn = document.getElementById('checkoutBtn');
                const breakBtnsContainer = document.getElementById('breakButtonsContainer');
                const takeBreakBtn = document.getElementById('takeBreakBtn');
                const resumeShiftBtn = document.getElementById('resumeShiftBtn');

                if (data.is_admin) {
                    currentUser.isAdmin = true;
                    dashName.innerHTML = `${currentUser.name} <span class="text-[10px] font-bold bg-slate-100 text-slate-600 px-2.5 py-1 rounded-full ml-3 border border-slate-200 align-middle">Admin</span>`;
                    if (adminBtn) adminBtn.classList.remove('class-hidden');
                } else {
                    currentUser.isAdmin = false;
                    dashName.textContent = currentUser.name;
                    if (adminBtn) adminBtn.classList.add('class-hidden');
                }


                // Conditional Button Rendering
                if (data.live_status === "Present Today") {
                    submitBtn.classList.add('class-hidden');

                    // Show Check-Out and Take Break
                    const gridGrp = document.querySelector('.action-buttons-grid');
                    if (gridGrp) gridGrp.style.display = 'flex';
                    checkoutBtn.classList.remove('class-hidden');
                    breakBtnsContainer.classList.remove('class-hidden');
                    takeBreakBtn.classList.remove('class-hidden');
                    resumeShiftBtn.classList.add('class-hidden');
                } else if (data.live_status === "On Break") {
                    submitBtn.classList.add('class-hidden');

                    // Hide Check-Out during break, show Resume Shift
                    const gridGrp = document.querySelector('.action-buttons-grid');
                    if (gridGrp) gridGrp.style.display = 'flex';
                    checkoutBtn.classList.add('class-hidden');
                    breakBtnsContainer.classList.remove('class-hidden');
                    takeBreakBtn.classList.add('class-hidden');
                    resumeShiftBtn.classList.remove('class-hidden');
                } else {
                    // Offline or Checked Out
                    submitBtn.classList.remove('class-hidden');
                    const gridGrp = document.querySelector('.action-buttons-grid');
                    if (gridGrp) gridGrp.style.display = 'none';
                    checkoutBtn.classList.add('class-hidden');
                    breakBtnsContainer.classList.add('class-hidden');
                }

                // Update text stats
                dashTotalPresent.textContent = data.present_days;
                dashTotalLeaves.textContent = data.leaves_taken;

                // Format last login
                if (data.last_login) {
                    const d = new Date(data.last_login);
                    dashLastLogin.textContent = `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
                } else {
                    dashLastLogin.textContent = 'Never';
                }

                // --- Shift Progress Logic ---
                const shiftContainer = document.getElementById('shiftTracker');
                const shiftTimeTxt = document.getElementById('shiftTimeText');
                const shiftBar = document.getElementById('shiftProgressBar');
                const shiftEta = document.getElementById('shiftEtaText');

                if (shiftInterval) clearInterval(shiftInterval);
                shiftBar.classList.remove('completed');

                if (data.first_check_in_today && (data.live_status === "Present Today" || data.live_status === "Checked Out")) {
                    shiftContainer.classList.remove('class-hidden');

                    const startTime = new Date(data.first_check_in_today).getTime();
                    const targetHours = 9;
                    const targetMs = targetHours * 60 * 60 * 1000;
                    const etaTime = new Date(startTime + targetMs);
                    shiftEta.textContent = `ETA: ${etaTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

                    let celebrated = false;

                    shiftInterval = setInterval(() => {
                        const now = new Date().getTime();
                        const elapsedMs = Math.max(0, now - startTime);

                        let hours = Math.floor(elapsedMs / (1000 * 60 * 60));
                        let mins = Math.floor((elapsedMs % (1000 * 60 * 60)) / (1000 * 60));

                        if (hours >= targetHours || data.live_status === "Checked Out") {
                            if (hours >= targetHours) { hours = targetHours; mins = 0; }
                            if (!celebrated && hours >= targetHours && data.live_status === "Present Today") {
                                celebrated = true;
                                if (typeof confetti !== 'undefined') {
                                    confetti({
                                        particleCount: 150,
                                        spread: 70,
                                        origin: { y: 0.6 },
                                        zIndex: 9999
                                    });
                                }
                                showToast('success', '🎉 Shift Completed! Great job today!');
                            }
                            if (hours >= targetHours) shiftBar.classList.add('completed');
                        }

                        shiftTimeTxt.textContent = `${hours}h ${mins}m`;
                        const percent = Math.min(100, (elapsedMs / targetMs) * 100);
                        shiftBar.style.width = percent + '%';

                    }, 1000);
                } else {
                    shiftContainer.classList.add('class-hidden');
                }

                // Update Status Badge (Preserving Tailwind HTML structure)
                if (data.is_online) {
                    dashLiveStatus.className = 'flex items-center gap-1.5 px-3 py-1.5 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 rounded-full text-[13px] font-semibold tracking-wide';
                    dashLiveStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span>${data.live_status}`;
                } else {
                    dashLiveStatus.className = 'flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 text-slate-500 rounded-full text-[13px] font-semibold tracking-wide';
                    dashLiveStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-slate-400"></span>${data.live_status}`;
                }

                // Render Chart
                renderChart(data.present_days, data.leaves_taken);

                return data; // REQUIRED for the Auto-CheckIn Engine to evaluate network
            } else {
                dashLiveStatus.className = 'flex items-center gap-1.5 px-3 py-1.5 bg-red-100 text-red-500 rounded-full text-[13px] font-semibold tracking-wide';
                dashLiveStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-red-400"></span>Server Error`;
                return null;
            }
        } catch (error) {
            console.error("Failed to fetch dashboard stats", error);
            dashLiveStatus.className = 'flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 text-slate-500 rounded-full text-[13px] font-semibold tracking-wide';
            dashLiveStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-slate-400"></span>Offline (Network Error)`;
            return null;
        }
    }

    function renderChart(present, leaves) {
        const canvas = document.getElementById('performanceChart');
        if (!canvas) return; // Exit silently if the current UI doesn't use the chart

        const ctx = canvas.getContext('2d');

        // Destroy existing chart to prevent overlap on refresh
        if (performanceChart) {
            performanceChart.destroy();
        }

        // If no data to show, display a gray empty circle
        if (present === 0 && leaves === 0) {
            performanceChart = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: ['No Data Yet'],
                    datasets: [{
                        data: [1],
                        backgroundColor: ['rgba(255, 255, 255, 0.1)'],
                        borderWidth: 0
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '80%',
                    plugins: { legend: { display: false } }
                }
            });
            return;
        }

        performanceChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Days Present', 'Leaves Taken'],
                datasets: [{
                    data: [present, leaves],
                    backgroundColor: [
                        '#10b981', // Emerald for present
                        '#ef4444'  // Red for leaves
                    ],
                    borderWidth: 0,
                    hoverOffset: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '75%',
                plugins: {
                    legend: {
                        position: 'bottom',
                        labels: {
                            color: '#94a3b8',
                            font: { family: 'Outfit', size: 12 }
                        }
                    }
                }
            }
        });
    }

    // --- Tab Switching Logic ---
    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            tabBtns.forEach(b => b.classList.remove('active'));
            tabContents.forEach(c => c.classList.add('class-hidden'));

            btn.classList.add('active');
            const targetId = btn.getAttribute('data-tab');
            document.getElementById(targetId).classList.remove('class-hidden');

            if (targetId === 'history-tab') {
                fetchHistory();
            } else if (targetId === 'admin-tab') {
                fetchAdminStats();
            } else if (targetId === 'profile-tab' && currentUser) {
                // Populate Profile Data
                const pName = document.getElementById('profileName');
                const pAvatar = document.getElementById('profileAvatarBig');
                const pRole = pName.nextElementSibling;

                if (pName) pName.textContent = currentUser.name;
                if (pRole) pRole.textContent = currentUser.isAdmin ? "Administrator" : "Employee";

                if (pAvatar) {
                    if (currentUser.picture) {
                        pAvatar.style.backgroundImage = `url("${currentUser.picture}")`;
                    } else {
                        // Fallback avatar based on their name initials
                        const safeName = encodeURIComponent(currentUser.name);
                        pAvatar.style.backgroundImage = `url("https://ui-avatars.com/api/?name=${safeName}&background=1c59f2&color=fff&size=128")`;
                    }
                }
            }
        });
    });

    // --- Manual Check-in Logic ---
    submitBtn.addEventListener('click', async (e) => {
        e.preventDefault();

        submitBtn.disabled = true;
        btnText.classList.add('class-hidden');
        spinner.classList.remove('class-hidden');
        hideToast();

        try {
            // Standard checkin ignoring IP for manual override
            const response = await fetch(`${API_BASE}/api/checkin`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ employee_id: currentUser.id, employee_name: currentUser.name })
            });

            const data = await response.json();

            if (response.ok) {
                showToast('success', data.message || 'Check-in successful!');
                fetchDashboardStats(); // Refresh Dashboard live
            } else {
                showToast('error', data.error || 'Failed to check in.');
            }
        } catch (error) {
            console.error('Error during check-in:', error);
            showToast('error', 'Network error. Please try again.');
        } finally {
            submitBtn.disabled = false;
            btnText.classList.remove('class-hidden');
            spinner.classList.add('class-hidden');
        }
    });

    // --- Manual Check-Out Logic ---
    const checkoutBtn = document.getElementById('checkoutBtn');
    if (checkoutBtn) {
        checkoutBtn.addEventListener('click', async () => {
            if (!currentUser) return;

            const btnTextOut = checkoutBtn.querySelector('.btn-text');
            const spinnerOut = checkoutBtn.querySelector('.spinner');

            checkoutBtn.disabled = true;
            btnTextOut.classList.add('class-hidden');
            spinnerOut.classList.remove('class-hidden');
            hideToast();

            try {
                const response = await fetch(`${API_BASE}/api/checkout`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: currentUser.id, employee_name: currentUser.name })
                });

                const data = await response.json();

                if (response.ok) {
                    showToast('success', data.message || 'Check-out successful!');
                    fetchDashboardStats(); // Refresh Dashboard live to show "Checked Out"
                } else {
                    showToast('error', data.error || 'Failed to check out.');
                }
            } catch (error) {
                console.error('Error during check-out:', error);
                showToast('error', 'Network error. Please try again.');
            } finally {
                checkoutBtn.disabled = false;
                btnTextOut.classList.remove('class-hidden');
                spinnerOut.classList.add('class-hidden');
            }
        });
    }

    // --- Break System Logic ---
    const takeBreakBtn = document.getElementById('takeBreakBtn');
    const resumeShiftBtn = document.getElementById('resumeShiftBtn');

    async function handleBreakAction(action, btnElement) {
        if (!currentUser) return;

        const btnTextInner = btnElement.querySelector('.btn-text');
        const spinnerInner = btnElement.querySelector('.spinner');

        btnElement.disabled = true;
        btnTextInner.classList.add('class-hidden');
        spinnerInner.classList.remove('class-hidden');
        hideToast();

        try {
            const response = await fetch(`${API_BASE}/api/break`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    employee_id: currentUser.id,
                    employee_name: currentUser.name,
                    action: action // 'start' or 'resume'
                })
            });

            const data = await response.json();

            if (response.ok) {
                showToast('success', data.message);
                fetchDashboardStats();
            } else {
                showToast('error', data.error || 'Failed to process break action.');
            }
        } catch (error) {
            console.error('Error during break action:', error);
            showToast('error', 'Network error. Please try again.');
        } finally {
            btnElement.disabled = false;
            btnTextInner.classList.remove('class-hidden');
            spinnerInner.classList.add('class-hidden');
        }
    }

    if (takeBreakBtn) {
        takeBreakBtn.addEventListener('click', (e) => {
            e.preventDefault();
            handleBreakAction('start', takeBreakBtn);
        });
    }
    if (resumeShiftBtn) {
        resumeShiftBtn.addEventListener('click', (e) => {
            e.preventDefault();
            handleBreakAction('resume', resumeShiftBtn);
        });
    }

    // --- Fetch History Logic ---
    async function fetchHistory() {
        logsList.classList.add('class-hidden');
        emptyState.classList.add('class-hidden');
        logsLoader.classList.remove('class-hidden');
        refreshBtn.style.animation = 'spin 1s linear infinite';

        try {
            const response = await fetch(`${API_BASE}/api/logs?employee_id=${encodeURIComponent(currentUser.id)}`);
            const data = await response.json();

            if (response.ok) {
                renderLogs(data);
            } else {
                console.error('Failed to fetch logs:', data.error);
                renderLogs([]);
            }
        } catch (error) {
            console.error('Network error fetching logs:', error);
            renderLogs([]);
        } finally {
            logsLoader.classList.add('class-hidden');
            refreshBtn.style.animation = 'none';
        }
    }

    refreshBtn.addEventListener('click', fetchHistory);

    // --- Render Logs Logic ---
    function renderLogs(logs) {
        logsList.innerHTML = '';

        if (!logs || logs.length === 0) {
            emptyState.classList.remove('class-hidden');
            return;
        }

        logs.forEach(log => {
            const date = new Date(log.check_in);
            const timeString = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const dateString = date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

            // Determine Icon and Colors based on Status
            let icon = 'history';
            let iconColor = 'text-slate-500';
            let dotColor = 'bg-slate-400';
            let titleText = log.status || "Activity Log";

            if (titleText.includes('Check In') || titleText.includes('Present')) {
                icon = 'login';
                iconColor = 'text-emerald-500';
                dotColor = 'bg-emerald-500';
            } else if (titleText.includes('Break')) {
                icon = 'restaurant';
                iconColor = 'text-amber-500';
                dotColor = 'bg-amber-500';
            } else if (titleText.includes('Out') || titleText.includes('Offline')) {
            }

            // Show delete button to admin or for own logs
            const canDelete = currentUser && (currentUser.isAdmin || log.employee_id === currentUser.id);

            const div = document.createElement('div');
            // Give it the Timeline wrapper styling (Tailwind positioning)
            div.className = 'relative bg-white p-4 rounded-xl shadow-sm border border-slate-100';
            div.id = `log-card-${log.id}`;

            div.innerHTML = `
                <!-- Timeline Dot -->
                <div class="absolute -left-[31px] top-5 w-4 h-4 rounded-full ${dotColor} border-4 border-background-light"></div>
                
                <div class="flex justify-between items-start mb-1">
                    <p class="text-base font-semibold text-slate-900 flex items-center gap-2">
                        <span class="material-symbols-outlined ${iconColor} text-sm">${icon}</span>
                        ${escapeHTML(titleText)}
                    </p>
                    <div class="flex items-center gap-2">
                        <span class="text-xs font-medium text-slate-500 bg-slate-100 px-2 py-1 rounded">${timeString}</span>
                        ${canDelete ? `<button onclick="deleteLog(${log.id}, this)" 
                            class="flex items-center justify-center w-7 h-7 rounded-full hover:bg-red-50 text-slate-300 hover:text-red-400 transition-colors">
                            <span class="material-symbols-outlined text-[18px]">delete</span>
                        </button>` : ''}
                    </div>
                </div>
                <!-- Additional Details -->
                <div class="text-xs text-slate-500 mt-2 font-medium">
                    <span class="text-slate-400">User:</span> ${escapeHTML(log.employee_name)}
                    <span class="mx-2">|</span>
                    <span class="text-slate-400">Date:</span> ${dateString}
                </div>
            `;
            logsList.appendChild(div);
        });

        // Global delete handler for log cards
        window.deleteLog = async (logId, btn) => {
            if (!currentUser) return;
            if (!confirm('Delete this attendance record?')) return;

            const card = document.getElementById(`log-card-${logId}`);
            if (card) card.style.opacity = '0.4';

            try {
                const res = await fetch(`${API_BASE}/api/logs/${logId}`, {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: currentUser.id })
                });
                const data = await res.json();
                if (res.ok) {
                    if (card) card.remove();
                    showToast('success', 'Record deleted.');
                } else {
                    if (card) card.style.opacity = '1';
                    showToast('error', data.error || 'Delete failed.');
                }
            } catch (err) {
                if (card) card.style.opacity = '1';
                showToast('error', 'Network error.');
            }
        };


        logsList.classList.remove('class-hidden');
    }

    // --- Toast Utilities ---
    let toastTimeout;
    function showToast(type, message) {
        clearTimeout(toastTimeout);

        // Base tailwind classes for the toast
        const baseClasses = "fixed top-4 left-1/2 -translate-x-1/2 max-w-[90%] w-max z-50 flex items-center gap-3 px-5 py-3 rounded-full shadow-xl transition-all duration-300 transform";

        if (type === 'success') {
            toast.className = `${baseClasses} bg-emerald-50 text-emerald-700 border border-emerald-200 scale-100 opacity-100 translate-y-4`;
            toastIcon.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`;
        } else {
            toast.className = `${baseClasses} bg-red-50 text-red-700 border border-red-200 scale-100 opacity-100 translate-y-4`;
            toastIcon.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
        }

        toastMessage.textContent = message;
        toastTimeout = setTimeout(hideToast, 4000);
    }

    function hideToast() {
        if (!toast) return;
        toast.classList.remove('scale-100', 'opacity-100', 'translate-y-4');
        toast.classList.add('scale-95', 'opacity-0');

        // Delay hide entirely so animation finishes
        setTimeout(() => {
            if (toast.classList.contains('opacity-0')) {
                toast.classList.add('class-hidden');
            }
        }, 300);
    }

    function escapeHTML(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // --- Admin Portal Logic ---
    async function fetchAdminStats() {
        if (!currentUser) return;

        const loader = document.getElementById('adminLoader');
        const emptyState = document.getElementById('adminEmpty');
        const tableContainer = document.getElementById('adminTableContainer');
        const tbody = document.getElementById('adminTableBody');
        const preTotal = document.getElementById('adminTotalPresent');
        const outTotal = document.getElementById('adminTotalCheckedOut');
        const offTotal = document.getElementById('adminTotalOffline');

        loader.classList.remove('class-hidden');
        emptyState.classList.add('class-hidden');
        tableContainer.classList.add('class-hidden');

        try {
            const response = await fetch(`${API_BASE}/api/admin/stats?employee_id=${encodeURIComponent(currentUser.id)}`);
            const data = await response.json();

            if (response.ok) {
                // Update Summary Cards
                preTotal.textContent = data.summary.present;
                outTotal.textContent = data.summary.checked_out;
                offTotal.textContent = data.summary.offline;

                if (data.employees.length === 0) {
                    emptyState.classList.remove('class-hidden');
                } else {
                    renderAdminTable(data.employees, tbody);
                    tableContainer.classList.remove('class-hidden');
                }
            } else {
                showToast('error', data.error || 'Failed to fetch admin stats');
                emptyState.classList.remove('class-hidden');
            }
        } catch (error) {
            console.error('Error fetching admin stats:', error);
            showToast('error', 'Network Error fetching Admin Data');
            emptyState.classList.remove('class-hidden');
        } finally {
            loader.classList.add('class-hidden');
        }
    }

    function renderAdminTable(employees, tbody) {
        tbody.innerHTML = '';

        employees.forEach(emp => {
            const tr = document.createElement('tr');

            // Format Last Seen Time
            let timeString = '--';
            if (emp.check_in) {
                const date = new Date(emp.check_in);
                timeString = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' - ' + date.toLocaleDateString([], { month: 'short', day: 'numeric' });
            }

            // Determine Status Badge Class
            let badgeClass = 'offline';
            if (emp.live_status === 'Present Today') badgeClass = 'online';
            if (emp.live_status === 'Checked Out') badgeClass = 'error';

            // Format Role
            const roleHTML = emp.role === 'Admin' ? `<span class="text-[10px] font-bold bg-slate-100 text-slate-600 px-2.5 py-1 rounded-full border border-slate-200">Admin</span>` : `<span style="color: var(--text-muted); font-size: 0.85rem;">Employee</span>`;

            tr.innerHTML = `
                <td style="padding: 1rem; border-bottom: 1px solid var(--card-border); color: var(--text-color); font-weight: 500;">${escapeHTML(emp.employee_name)}</td>
                <td style="padding: 1rem; border-bottom: 1px solid var(--card-border);">${roleHTML}</td>
                <td style="padding: 1rem; border-bottom: 1px solid var(--card-border);"><span class="status-badge ${badgeClass}" style="position: static; transform: none; display: inline-block;">${emp.live_status}</span></td>
                <td style="padding: 1rem; border-bottom: 1px solid var(--card-border); color: var(--text-muted);">${timeString}</td>
                <td style="padding: 1rem; border-bottom: 1px solid var(--card-border); color: var(--text-muted); font-size: 0.85rem;">${escapeHTML(emp.employee_id)}</td>
                <td style="padding: 1rem; border-bottom: 1px solid var(--card-border); text-align: right;">
                    <button onclick="openEmployeeReport('${escapeHTML(emp.employee_id)}', '${escapeHTML(emp.employee_name)}')" class="px-3 py-1.5 bg-primary/10 text-primary text-xs font-bold rounded-lg hover:bg-primary hover:text-white transition-colors">
                        View Report
                    </button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    }

    const refreshAdminBtn = document.getElementById('refreshAdminBtn');
    if (refreshAdminBtn) {
        refreshAdminBtn.addEventListener('click', () => {
            refreshAdminBtn.style.animation = 'spin 1s linear infinite';
            fetchAdminStats().then(() => {
                refreshAdminBtn.style.animation = 'none';
            });
        });
    }

    // --- Admin Employee Report Logic ---
    let currentReportEmployeeId = null;
    let currentReportEmployeeName = null;
    let currentReportData = [];

    const adminReportModal = document.getElementById('adminReportModal');
    const adminReportPanel = document.getElementById('adminReportPanel');
    const closeReportBtn = document.getElementById('closeReportBtn');
    const adminReportBackdrop = document.getElementById('adminReportBackdrop');
    const reportMonthPicker = document.getElementById('reportMonthPicker');
    const fetchReportBtn = document.getElementById('fetchReportBtn');
    const reportTableBody = document.getElementById('reportTableBody');
    const reportLoader = document.getElementById('reportLoader');
    const adminReportSubtitle = document.getElementById('adminReportSubtitle');
    const downloadReportBtn = document.getElementById('downloadReportBtn');

    // Make global so it can be called from inline onclick in the table
    window.openEmployeeReport = function (empId, empName) {
        currentReportEmployeeId = empId;
        currentReportEmployeeName = empName;

        // Default to current month
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        reportMonthPicker.value = `${yyyy}-${mm}`;

        adminReportSubtitle.textContent = `Viewing records for ${empName}`;
        reportTableBody.innerHTML = '';
        currentReportData = [];

        adminReportModal.classList.remove('class-hidden');
        // Small timeout for css transition to apply
        setTimeout(() => {
            adminReportPanel.classList.remove('translate-x-full');
        }, 10);

        fetchEmployeeReport();
    };

    function closeEmployeeReport() {
        adminReportPanel.classList.add('translate-x-full');
        setTimeout(() => {
            adminReportModal.classList.add('class-hidden');
        }, 300);
    }

    if (closeReportBtn) closeReportBtn.addEventListener('click', closeEmployeeReport);
    if (adminReportBackdrop) adminReportBackdrop.addEventListener('click', closeEmployeeReport);

    if (fetchReportBtn) {
        fetchReportBtn.addEventListener('click', fetchEmployeeReport);
    }

    async function fetchEmployeeReport() {
        if (!currentReportEmployeeId || !currentUser.isAdmin) return;

        const [year, month] = reportMonthPicker.value.split('-');
        if (!year || !month) return;

        reportLoader.classList.remove('class-hidden');
        reportTableBody.innerHTML = '';
        currentReportData = [];

        try {
            const res = await fetch(`${API_BASE}/api/admin/report?admin_id=${encodeURIComponent(currentUser.id)}&target_employee_id=${encodeURIComponent(currentReportEmployeeId)}&month=${month}&year=${year}`);
            const data = await res.json();

            if (!res.ok) throw new Error(data.error || "Failed to fetch");

            currentReportData = data;

            if (data.length === 0) {
                reportTableBody.innerHTML = `<tr><td colspan="3" class="py-6 text-center text-slate-500 text-sm">No attendance records found for this month.</td></tr>`;
            } else {
                data.forEach(log => {
                    const dateObj = new Date(log.check_in);
                    const dateStr = dateObj.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
                    const timeStr = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

                    let statusClass = "text-slate-600";
                    if (log.status === "Present Today") statusClass = "text-emerald-600 font-medium";
                    if (log.status === "Checked Out" || log.status.includes("Auto")) statusClass = "text-rose-600 font-medium";
                    if (log.status === "On Break") statusClass = "text-amber-600 font-medium";

                    const tr = document.createElement('tr');
                    tr.className = "border-b border-slate-100 hover:bg-slate-50";
                    tr.innerHTML = `
                        <td class="py-3 px-4 text-sm text-slate-900 font-medium">${dateStr}</td>
                        <td class="py-3 px-4 text-sm text-slate-500">${timeStr}</td>
                        <td class="py-3 px-4 text-sm ${statusClass}">${escapeHTML(log.status)}</td>
                    `;
                    reportTableBody.appendChild(tr);
                });
            }

        } catch (error) {
            console.error("Report Fetch Error:", error);
            showToast('error', error.message);
        } finally {
            reportLoader.classList.add('class-hidden');
        }
    }

    if (downloadReportBtn) {
        downloadReportBtn.addEventListener('click', () => {
            if (currentReportData.length === 0) {
                showToast('error', 'No data available to download for this month.');
                return;
            }

            const [year, month] = reportMonthPicker.value.split('-');
            const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
            const monthName = monthNames[parseInt(month) - 1];
            const safeName = currentReportEmployeeName.replace(/[^a-z0-9]/gi, '_').toLowerCase();

            // Build HTML Table for Excel
            let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">';
            html += '<head><meta charset="UTF-8"><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>Attendance Report</x:Name><x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--></head>';
            html += '<body>';
            html += '<table>';

            // Title Row
            html += '<tr><td colspan="4" style="font-size:16pt; font-weight:bold; padding:10px; color:#1c59f2; font-family:Calibri;">Employee Attendance Report</td></tr>';

            // Metadata Rows
            html += '<tr><td style="font-weight:bold; padding:5px 10px; font-family:Calibri; color:#334155;">Employee Name:</td><td colspan="3" style="padding:5px 10px; font-family:Calibri;">' + escapeHTML(currentReportEmployeeName) + '</td></tr>';
            html += '<tr><td style="font-weight:bold; padding:5px 10px; font-family:Calibri; color:#334155;">Employee ID:</td><td colspan="3" style="padding:5px 10px; font-family:Calibri;">' + escapeHTML(currentReportEmployeeId) + '</td></tr>';
            html += '<tr><td style="font-weight:bold; padding:5px 10px; font-family:Calibri; color:#334155;">Report Month:</td><td colspan="3" style="padding:5px 10px; font-family:Calibri;">' + monthName + ' ' + year + '</td></tr>';

            // Blank Row
            html += '<tr><td colspan="4"></td></tr>';

            // Table Header
            html += '<tr>';
            ['Day', 'Date', 'Check-In Time', 'Status'].forEach(h => {
                html += '<td style="background:#1c59f2; color:#ffffff; font-weight:bold; padding:8px 12px; border:1px solid #1c59f2; font-family:Calibri; font-size:11pt; text-align:center;">' + h + '</td>';
            });
            html += '</tr>';

            // Data Rows
            currentReportData.forEach((log, i) => {
                const dateObj = new Date(log.check_in);
                const dayName = dateObj.toLocaleDateString('default', { weekday: 'long' });
                const dateStr = dateObj.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' });
                const timeStr = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

                // Status color
                let statusColor = '#64748b';
                if (log.status === 'Present Today') statusColor = '#16a34a';
                if (log.status === 'Checked Out' || log.status.includes('Auto')) statusColor = '#dc2626';
                if (log.status === 'On Break') statusColor = '#d97706';

                const bgColor = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                const cellStyle = 'padding:6px 12px; border:1px solid #e2e8f0; font-family:Calibri; font-size:10pt; background:' + bgColor + ';';

                html += '<tr>';
                html += '<td style="' + cellStyle + '">' + dayName + '</td>';
                html += '<td style="' + cellStyle + '">' + dateStr + '</td>';
                html += '<td style="' + cellStyle + ' text-align:center;">' + timeStr + '</td>';
                html += '<td style="' + cellStyle + ' color:' + statusColor + '; font-weight:bold;">' + escapeHTML(log.status) + '</td>';
                html += '</tr>';
            });

            html += '</table>';
            html += '</body></html>';

            // Create Blob & Trigger Download
            const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');

            link.setAttribute('href', url);
            link.setAttribute('download', safeName + '_attendance_' + year + '_' + month + '.xls');
            link.style.visibility = 'hidden';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        });
    }
    // --- Interactive Calendar Logic ---
    const prevMonthBtn = document.getElementById('prevMonthBtn');
    const nextMonthBtn = document.getElementById('nextMonthBtn');
    const calendarMonthText = document.getElementById('calendarMonthText');
    const calendarGrid = document.getElementById('calendarGrid');

    let currentCalendarDate = new Date();
    let selectedDates = []; // Track selected leave days

    function renderCalendar() {
        if (!calendarGrid) return;
        calendarGrid.innerHTML = '';

        const year = currentCalendarDate.getFullYear();
        const month = currentCalendarDate.getMonth();

        const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        if (calendarMonthText) calendarMonthText.textContent = `${monthNames[month]} ${year}`;

        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();

        // Empty slots for first week
        for (let i = 0; i < firstDay; i++) {
            const emptyDiv = document.createElement('div');
            emptyDiv.className = `h-10 w-full col-start-${i + 1}`;
            calendarGrid.appendChild(emptyDiv);
        }

        // Render days
        for (let day = 1; day <= daysInMonth; day++) {
            const btn = document.createElement('button');
            const dateStr = `${year}-${month + 1}-${day}`;

            // Check if selected
            if (selectedDates.includes(dateStr)) {
                btn.className = "h-10 w-full text-white bg-primary/10 rounded-max text-sm font-medium relative";
                btn.innerHTML = `<div class="absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-primary shadow-md shadow-primary/30 z-10 text-white font-bold">${day}</div>`;
            } else {
                btn.className = "h-10 w-full text-slate-700 dark:text-slate-300 text-sm font-medium";
                btn.innerHTML = `<div class="flex size-full items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">${day}</div>`;
            }

            btn.onclick = () => {
                if (selectedDates.includes(dateStr)) {
                    selectedDates = selectedDates.filter(d => d !== dateStr);
                } else {
                    selectedDates.push(dateStr);
                }
                renderCalendar(); // Re-render to show selection
            };

            calendarGrid.appendChild(btn);
        }

        // Update the selected dates summary pills
        const summary = document.getElementById('selectedDatesSummary');
        const pillsContainer = document.getElementById('selectedDatePills');
        if (summary && pillsContainer) {
            if (selectedDates.length > 0) {
                summary.classList.remove('class-hidden');
                pillsContainer.innerHTML = selectedDates
                    .sort()
                    .map(d => {
                        const parts = d.split('-');
                        const date = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
                        const label = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
                        return `<span class="inline-flex items-center gap-1 text-xs font-bold bg-primary/15 text-primary px-2.5 py-1 rounded-full">${label}</span>`;
                    })
                    .join('');
            } else {
                summary.classList.add('class-hidden');
            }
        }
    }

    // Global helper to clear all selected dates
    window.clearAllDates = () => {
        selectedDates = [];
        renderCalendar();
    };


    if (prevMonthBtn && nextMonthBtn) {
        prevMonthBtn.addEventListener('click', () => {
            currentCalendarDate.setMonth(currentCalendarDate.getMonth() - 1);
            renderCalendar();
        });
        nextMonthBtn.addEventListener('click', () => {
            currentCalendarDate.setMonth(currentCalendarDate.getMonth() + 1);
            renderCalendar();
        });
        renderCalendar(); // Initial render
    }

    // ============================================================
    // === NOTIFICATION SYSTEM ====================================
    // ============================================================

    const notificationBellBtn = document.getElementById('notificationBellBtn');
    const notificationBadge = document.getElementById('notificationBadge');
    const notificationsModal = document.getElementById('notificationsModal');
    const notificationsPanel = document.getElementById('notificationsPanel');
    const notificationsBackdrop = document.getElementById('notificationsBackdrop');
    const closeNotificationsBtn = document.getElementById('closeNotificationsBtn');
    const notificationsList = document.getElementById('notificationsList');
    const notifLoader = document.getElementById('notifLoader');
    const notifEmptyState = document.getElementById('notifEmptyState');

    function openNotifications() {
        notificationsModal.classList.remove('class-hidden');
        setTimeout(() => {
            notificationsPanel.classList.remove('translate-x-full');
            notificationsPanel.classList.add('translate-x-0');
        }, 10);
        fetchNotifications();
    }

    function closeNotifications() {
        notificationsPanel.classList.remove('translate-x-0');
        notificationsPanel.classList.add('translate-x-full');
        setTimeout(() => {
            notificationsModal.classList.add('class-hidden');
        }, 300);
    }

    if (notificationBellBtn) notificationBellBtn.addEventListener('click', openNotifications);
    if (closeNotificationsBtn) closeNotificationsBtn.addEventListener('click', closeNotifications);
    if (notificationsBackdrop) notificationsBackdrop.addEventListener('click', closeNotifications);

    // Profile page specific buttons
    const profileNotificationsBtn = document.getElementById('profileNotificationsBtn');
    if (profileNotificationsBtn) profileNotificationsBtn.addEventListener('click', openNotifications);

    const profilePersonalInfoBtn = document.getElementById('profilePersonalInfoBtn');
    if (profilePersonalInfoBtn) {
        profilePersonalInfoBtn.addEventListener('click', () => {
            showToast('info', 'Personal Info settings coming soon.');
        });
    }

    async function fetchNotifications() {
        if (!currentUser || !notificationsList) return;
        notifLoader.classList.remove('class-hidden');
        notifEmptyState.classList.add('class-hidden');
        notificationsList.innerHTML = '';

        try {
            const res = await fetch(`${API_BASE}/api/notifications/${encodeURIComponent(currentUser.id)}`);
            const data = await res.json();

            notifLoader.classList.add('class-hidden');

            if (!data || data.length === 0) {
                notifEmptyState.classList.remove('class-hidden');
                return;
            }

            // Update badge count for unread
            const unread = data.filter(n => !n.is_read).length;
            if (notificationBadge) {
                if (unread > 0) {
                    notificationBadge.classList.remove('class-hidden');
                } else {
                    notificationBadge.classList.add('class-hidden');
                }
            }

            data.forEach(notif => renderNotificationItem(notif));
        } catch (err) {
            notifLoader.classList.add('class-hidden');
            notifEmptyState.classList.remove('class-hidden');
            console.error('Failed to fetch notifications', err);
        }
    }

    function renderNotificationItem(notif) {
        const li = document.createElement('li');
        const isUnread = !notif.is_read;
        const isLeaveRequest = notif.type === 'leave_request';
        const isLeaveResult = notif.type === 'leave_result';

        const iconName = isLeaveRequest ? 'event_busy' : isLeaveResult ? 'notifications_active' : 'info';
        const bgColor = isUnread ? 'bg-blue-50 border-blue-100' : 'bg-white border-slate-100';
        const dotColor = isUnread ? 'bg-primary' : 'bg-transparent';

        const resultStatus = notif.metadata?.status;
        const resultBadge = resultStatus === 'Approved'
            ? '<span class="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full">✅ Approved</span>'
            : resultStatus === 'Rejected'
                ? '<span class="inline-flex items-center gap-1 text-xs font-bold text-red-700 bg-red-100 px-2 py-0.5 rounded-full">❌ Rejected</span>'
                : '';

        const timeAgo = formatTimeAgo(new Date(notif.created_at));

        li.innerHTML = `
            <div class="relative p-4 rounded-2xl border ${bgColor} shadow-sm">
                ${isUnread ? `<span class="absolute top-3 right-3 w-2.5 h-2.5 rounded-full ${dotColor}"></span>` : ''}
                <div class="flex gap-3 items-start">
                    <div class="shrink-0 w-10 h-10 rounded-full flex items-center justify-center ${isLeaveRequest ? 'bg-primary/10 text-primary' : isLeaveResult ? 'bg-amber-100 text-amber-600' : 'bg-slate-100 text-slate-500'}">
                        <span class="material-symbols-outlined text-[20px]">${iconName}</span>
                    </div>
                    <div class="flex-1 min-w-0">
                        <p class="text-sm font-bold text-slate-900 leading-tight">${escapeHTML(notif.title)}</p>
                        <p class="text-xs text-slate-500 mt-0.5 leading-relaxed">${escapeHTML(notif.message)}</p>
                        ${resultBadge}
                        <p class="text-[11px] text-slate-400 mt-1.5">${timeAgo}</p>
                        
                        ${isLeaveRequest && currentUser && currentUser.isAdmin ? `
                        <div class="flex gap-2 mt-3">
                            <button onclick="handleLeaveAction(${notif.id}, 'accept', this)" 
                                class="flex-1 py-2 text-xs font-bold text-white bg-emerald-500 hover:bg-emerald-600 rounded-full active:scale-95 transition-all">
                                ✅ Accept
                            </button>
                            <button onclick="handleLeaveAction(${notif.id}, 'reject', this)"
                                class="flex-1 py-2 text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-full active:scale-95 transition-all border border-red-200">
                                ❌ Reject
                            </button>
                        </div>` : ''}
                    </div>
                </div>
            </div>
        `;
        notificationsList.appendChild(li);
    }

    // Global handler for Admin Accept/Reject actions (must be on window)
    window.handleLeaveAction = async (notifId, action, btn) => {
        if (!currentUser) return;
        const container = btn.closest('.flex.gap-2');
        if (container) container.innerHTML = '<p class="text-xs text-slate-400 mt-2 italic">Processing...</p>';

        try {
            const res = await fetch(`${API_BASE}/api/notifications/action`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    notification_id: notifId,
                    action: action,
                    admin_id: currentUser.id
                })
            });
            const data = await res.json();
            if (res.ok) {
                showToast('success', `Leave request ${action === 'accept' ? 'Approved ✅' : 'Rejected ❌'}`);
                fetchNotifications(); // Refresh the panel
            } else {
                showToast('error', data.error || 'Action failed.');
            }
        } catch (err) {
            showToast('error', 'Network error.');
        }
    };

    function formatTimeAgo(date) {
        const diffMs = Date.now() - date.getTime();
        const mins = Math.floor(diffMs / 60000);
        if (mins < 1) return 'Just now';
        if (mins < 60) return `${mins}m ago`;
        const hrs = Math.floor(mins / 60);
        if (hrs < 24) return `${hrs}h ago`;
        return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }

    // ============================================================
    // === LEAVE REQUEST SUBMIT ===================================
    // ============================================================

    const submitLeaveBtn = document.getElementById('submitLeaveBtn');
    const leaveReasonInput = document.getElementById('leaveReasonInput');

    if (submitLeaveBtn) {
        submitLeaveBtn.addEventListener('click', async () => {
            if (!currentUser) return;
            if (!selectedDates || selectedDates.length === 0) {
                showToast('error', 'Please select at least one leave date on the calendar.');
                return;
            }

            const reason = leaveReasonInput ? leaveReasonInput.value.trim() : '';
            submitLeaveBtn.disabled = true;
            submitLeaveBtn.textContent = 'Submitting...';

            try {
                const res = await fetch(`${API_BASE}/api/leave/request`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        employee_id: currentUser.id,
                        employee_name: currentUser.name,
                        reason: reason,
                        dates: selectedDates
                    })
                });
                const data = await res.json();
                if (res.ok) {
                    showToast('success', 'Leave request submitted successfully!');
                    selectedDates = [];
                    renderCalendar();
                    if (leaveReasonInput) leaveReasonInput.value = '';
                } else {
                    showToast('error', data.error || 'Failed to submit request.');
                }
            } catch (err) {
                showToast('error', 'Network error. Please try again.');
            } finally {
                submitLeaveBtn.disabled = false;
                submitLeaveBtn.textContent = 'Submit Request';
            }
        });
    }

    // Auto-refresh notifications badge every 10 seconds for near-real-time updates
    let lastUnreadCount = 0;
    async function pollNotifications() {
        if (!currentUser || !notificationBadge) return;
        try {
            const res = await fetch(`${API_BASE}/api/notifications/${encodeURIComponent(currentUser.id)}`);
            if (!res.ok) return;
            const data = await res.json();
            const unread = data.filter(n => !n.is_read).length;

            if (unread > 0) {
                notificationBadge.classList.remove('class-hidden');
                notificationBadge.textContent = unread > 9 ? '9+' : (unread > 1 ? unread : '');

                // If NEW notifications arrived since last check — pulse the bell
                if (unread > lastUnreadCount) {
                    const bellBtn = document.getElementById('notificationBellBtn');
                    if (bellBtn) {
                        bellBtn.classList.add('animate-bounce');
                        setTimeout(() => bellBtn.classList.remove('animate-bounce'), 2000);
                    }
                }
            } else {
                notificationBadge.classList.add('class-hidden');
                notificationBadge.textContent = '';
            }
            lastUnreadCount = unread;
        } catch (e) { /* Silent fail - no network disruption */ }
    }

    // Run immediately on load, then every 10 seconds
    pollNotifications();
    setInterval(pollNotifications, 10000);

    // --- Pull-to-Refresh Gesture ---
    (function initPullToRefresh() {
        const homeTab = document.getElementById('checkin-tab');
        const indicator = document.getElementById('pullRefreshIndicator');
        const spinner = document.getElementById('pullRefreshSpinner');
        const refreshText = document.getElementById('pullRefreshText');
        if (!homeTab || !indicator) return;

        let startY = 0;
        let pulling = false;
        let isRefreshing = false;
        const THRESHOLD = 80; // px needed to trigger refresh

        homeTab.addEventListener('touchstart', (e) => {
            // Only activate when scrolled to top
            if (homeTab.scrollTop <= 0 && !isRefreshing) {
                startY = e.touches[0].clientY;
                pulling = true;
            }
        }, { passive: true });

        homeTab.addEventListener('touchmove', (e) => {
            if (!pulling || isRefreshing) return;

            const currentY = e.touches[0].clientY;
            const pullDistance = Math.max(0, currentY - startY);

            if (pullDistance > 10 && homeTab.scrollTop <= 0) {
                // Cap the visual distance
                const visualDistance = Math.min(pullDistance, THRESHOLD * 1.5);
                const progress = Math.min(pullDistance / THRESHOLD, 1);

                indicator.style.maxHeight = visualDistance + 'px';
                indicator.style.opacity = progress;
                indicator.style.paddingTop = (progress * 12) + 'px';
                indicator.style.paddingBottom = (progress * 12) + 'px';

                // Rotate spinner based on drag distance
                spinner.style.transform = `rotate(${pullDistance * 3}deg)`;

                if (pullDistance >= THRESHOLD) {
                    refreshText.textContent = 'Release to refresh';
                    refreshText.classList.remove('text-slate-400');
                    refreshText.classList.add('text-primary');
                } else {
                    refreshText.textContent = 'Pull to refresh';
                    refreshText.classList.remove('text-primary');
                    refreshText.classList.add('text-slate-400');
                }
            }
        }, { passive: true });

        homeTab.addEventListener('touchend', async () => {
            if (!pulling) return;
            pulling = false;

            const currentHeight = parseInt(indicator.style.maxHeight) || 0;

            if (currentHeight >= THRESHOLD && !isRefreshing) {
                // Trigger refresh!
                isRefreshing = true;
                refreshText.textContent = 'Refreshing...';
                refreshText.classList.remove('text-slate-400');
                refreshText.classList.add('text-primary');
                spinner.style.transform = '';
                spinner.style.animation = 'spin 0.6s linear infinite';

                // Hold the indicator visible
                indicator.style.maxHeight = '50px';
                indicator.style.opacity = '1';
                indicator.style.paddingTop = '12px';
                indicator.style.paddingBottom = '12px';

                try {
                    await fetchDashboardStats();
                    showToast('success', 'Dashboard refreshed!');
                } catch (e) {
                    showToast('error', 'Refresh failed. Try again.');
                }

                // Collapse the indicator
                setTimeout(() => {
                    indicator.style.maxHeight = '0';
                    indicator.style.opacity = '0';
                    indicator.style.paddingTop = '0';
                    indicator.style.paddingBottom = '0';
                    spinner.style.animation = '';
                    isRefreshing = false;
                }, 400);
            } else {
                // Didn't pull far enough — collapse
                indicator.style.maxHeight = '0';
                indicator.style.opacity = '0';
                indicator.style.paddingTop = '0';
                indicator.style.paddingBottom = '0';
                spinner.style.transform = '';
            }
        }, { passive: true });
    })();

});


