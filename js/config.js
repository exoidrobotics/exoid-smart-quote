// Public configuration. The web app URL is not a secret: every request is checked on the server with a session token.
// The live backend (Google Apps Script on the owner's private Sheet). Empty = demo mode with made-up data; ?mock=1 forces the demo.
export const API_URL = 'https://script.google.com/macros/s/AKfycbxO4jC9Oqp7jUSSAToVFlchJccYBWy7w7cdjbu7atSB-onkIQXLyUwGNpPWMfZhQN6Z/exec';

// Shown in the top bar so you can tell which version is loaded. Bumped with every update.
export const BUILD = '2026-12-04.3';
