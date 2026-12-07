const dashboardLink = document.querySelector('.site-brand');
const dashboardDestination = fetch('/api/auth/session')
    .then(async response => {
        if (!response.ok) return 'login_screen.html';
        const { role } = await response.json();
        return role === 'Administrator' ? 'admin_dashboard.html' : 'user_dashboard.html';
    })
    .catch(() => dashboardLink.getAttribute('href'));

let destinationReady = false;
dashboardDestination.then(destination => {
    dashboardLink.href = destination;
    destinationReady = true;
});

dashboardLink.addEventListener('click', async event => {
    if (destinationReady || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.location.assign(await dashboardDestination);
});
