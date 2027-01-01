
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

## Fix: Room type dropdown options not visible (2027-01-01)

User reported that the Room type dropdown in New meeting showed empty rows (no Temporary room / Permanent room options).

- Cause: `@material/web` 2.5.0 `md-select-option` has no `headline` attribute. Its text must be slotted into `slot="headline"`. The wrapper set `headline={option.label}`, so options had no text and the field showed no selected value.
- Fix: `MdSelect` in `src/ui/material/fields.tsx` now renders `<span slot="headline">{option.label}</span>` inside each option. Added menu color tokens in `src/styles/base.css`.
- Checks: tsc and build pass. Synced to `opensource/`. Deployed and pushed.

## Fix: Room type select box width overflow (2027-01-01)

User reported that the Room type select box looked broken and spilled past its column.

- Cause: `@material/web` `md-filled-select` has a shadow style `min-width: 210px`. In the 2-column grid, that forced the field wider than its column and over the neighbor.
- Fix: set `min-width: 0` on `md-filled-select` and `.md-field` in `src/styles/base.css`.
- Checks: build pass. Synced to `opensource/`. Deployed and pushed.

## Fix: Room type value wraps and spills below the box (2027-01-01)

User reported that the selected Room type value ("Temporary room") wrapped to a second line and spilled below the field box on narrow widths.

- Fix: `MdSelect` now supports an optional `displayText` per option, shown in the closed field. Room type uses short display text ("Temporary" / "Permanent"), while the open menu keeps the full "Temporary room" / "Permanent room" labels. Also raised the field row breakpoint from `sm` to `md` so the field gets full width on narrower screens, and set the select value text to 14px.
- Checks: tsc and build pass. Synced to `opensource/`. Deployed and pushed.
