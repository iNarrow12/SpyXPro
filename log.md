
## Fix: My rooms Open for permanent rooms (2027-01-01)

User reported that after creating a permanent room, joining, disconnecting, and trying to join again, the UI said "The room was not found" and the room still showed as live.

- Cause: in `src/views/home/home-screen.tsx`, the "My rooms" tab Open button called `openJoin(p.name, p.name, p.password)`, passing the permanent room name as if it were a room ID. `openJoin` does not resolve permanent names, so it failed with ROOM_NOT_FOUND.
- Fix: changed the Open button to call `openOwnedPermanentRoom(p.name, p.password)`, which joins the current session or reopens the permanent room when it ended/cancelled. Exposed `openOwnedPermanentRoom` from `useHomeRooms` and destructured it in `HomeScreen`.
- Checks: typecheck pass, ESLint 0 errors, npm test 79 pass, npm run build pass.
- Synced the same change to `opensource/`. Pushed to GitHub.

## Fix: Settings and Sign out menu items (2027-01-01)

User reported that clicking Settings in the avatar menu did not open Settings, and clicking Sign out did not sign out.

- Cause: `.z-topbar` has `z-index: 40`, so its popover menu is trapped in the header stacking context. `.z-scrim` had `z-index: 50` at root, so it sat above the whole header and blocked clicks on the menu. The click hit the scrim, which only closed the menu.
- Fix: lowered `.z-scrim` to `z-index: 30` in `src/styles/home.css` so the header (40) and its menu are above the scrim, while page content stays below it.
- Checks: npm run build pass. Synced to `opensource/`. Deployed and pushed.
