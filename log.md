
## Fix: My rooms Open for permanent rooms (2027-01-01)

User reported that after creating a permanent room, joining, disconnecting, and trying to join again, the UI said "The room was not found" and the room still showed as live.

- Cause: in `src/views/home/home-screen.tsx`, the "My rooms" tab Open button called `openJoin(p.name, p.name, p.password)`, passing the permanent room name as if it were a room ID. `openJoin` does not resolve permanent names, so it failed with ROOM_NOT_FOUND.
- Fix: changed the Open button to call `openOwnedPermanentRoom(p.name, p.password)`, which joins the current session or reopens the permanent room when it ended/cancelled. Exposed `openOwnedPermanentRoom` from `useHomeRooms` and destructured it in `HomeScreen`.
- Checks: typecheck pass, ESLint 0 errors, npm test 79 pass, npm run build pass.
- Synced the same change to `opensource/`. Pushed to GitHub.
