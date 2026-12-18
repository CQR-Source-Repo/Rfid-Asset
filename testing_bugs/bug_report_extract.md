2cqr Asset Web App — Bug Report with Screenshots

Site: https://testrfidasset.2cqr.in   |   Date: 11 Dec 2026   |   Automated browser testing (Playwright)

Each bug shows its test-case ID, where it is, severity, what should happen, what actually happened, and a screenshot taken when the bug was seen. Your 14 manual bugs are listed at the end (no screenshots — those came from your own manual testing).

A. Bugs found by automated testing (30)

A1.  W-AUD-008 — Non-admin access to Audit Log

Module: Audit Log      Severity: High

What happens: A Normal user can open and read the full User Audit Log.

Steps: 1. Open /audit-log

Expected: Allowed only as agreed (confirm); no other users' private data.

Actual: Normal user can open /audit-log and see the full User Audit Log (864 entries) including other users (admin, jk, mk). Should be admin-only.

A2.  W-LOC-009 — Delete location with assets

Module: Locations      Severity: High

What happens: BUG (HIGH): Deleting a location that has assets leaves those assets with no location. Block the delete, or ask where to move the assets first.

Steps: 1. Delete it

Expected: Blocked or clear warning.

Actual: HIGH: QA-TEST-Loc-Child had 4 assets. Delete showed only "All sub-locations will also be deleted" (no word about assets) and then deleted it (server 200). The 4 assets now have NO location (shown as "—"). Deleting a location in use should be blocked (like asset types) or ask where to move the assets.

A3.  W-NAV-004 — Administrator cannot Import

Module: Navigation & Roles      Severity: High

What happens: A Normal user can open the Import page by typing its URL.

Steps: 1. Open /import

Expected: Not allowed.

Actual: Normal user can open /import directly by URL - the upload form, tabs and "Download sample" are all available. Import is only hidden from the menu, not blocked by role.

A4.  W-NAV-005 — Administrator cannot Reorganize locations

Module: Navigation & Roles      Severity: High

What happens: A Normal user sees the Locations Reorganize / Location Type tabs.

Steps: 1. Open Locations > Reorganize

Expected: Tab hidden or Update refused.

Actual: Normal user sees the Locations "Reorganize" and "Location Type" tabs (should be Super Administrator only).

Screenshot: not captured in automation (this one needs a normal-user session to show on screen).

A5.  W-SEC-013 — Page inside another site (clickjacking)

Module: Security      Severity: High

What happens: No X-Frame-Options / CSP frame-ancestors — page can be framed (clickjacking).

Steps: 1. Load the app in an iframe on another page

Expected: Blocked.

Actual: No X-Frame-Options and no CSP frame-ancestors, so the page can be loaded inside another site (clickjacking risk). Confirm with ZAP.

A6.  W-SEC-016 — Login token storage

Module: Security      Severity: High

What happens: Access/refresh tokens stored in sessionStorage (readable by page scripts).

Steps: 1. Check browser storage and cookies

Expected: Token secure (HttpOnly / Secure cookie or short-lived). Not in address.

Actual: Access and refresh tokens kept in sessionStorage (rfid_access_token, rfid_refresh_token) – any script on the page can read them; not an HttpOnly Secure cookie.

A7.  W-USR-018 — Delete own account

Module: Users      Severity: High

What happens: BUG (Medium): Delete button is shown on the logged-in admin's own account. Hide it and block self-delete on the server. (Not confirmed in test.)

Steps: 1. Delete user X

Expected: Not allowed.

Actual: Logged in as admin, the Delete button on the admin account itself is active and shows the normal "Are you sure you want to delete admin?" box. Cancelled (not confirmed, to avoid locking out the admin). The screen should not offer this; developer to confirm the server also blocks it.

A8.  W-USR-019 — Lower own role

Module: Users      Severity: High

What happens: BUG (Medium): Admin can change their own role in the form. Lock own role. (Not saved in test.)

Steps: 1. Edit own role to Normal

Expected: Not allowed.

Actual: In Edit on the admin account (own account), the Profile Type can be changed to Normal - the dropdown is not locked. Cancelled without saving. Lowering your own role should not be possible.

A9.  W-USR-011 — Weak password

Module: Users      Severity: High

What happens: BUG (High): Password "1" is accepted for a new user. Add a password rule (min 8 chars, letters + numbers).

Steps: 1. Password '1'

Expected: Refused by strength rule (confirm rule with team).

Actual: Password "1" (one character) was accepted when creating QA-TEST-Normal. There is no password strength rule (length / mix of characters).

A10.  W-AST-009 — RFID shorter / longer than 24 characters

Module: Assets      Severity: Medium

What happens: BUG (Medium): RFID tag of any length is accepted. Add a length rule (e.g. 24 hex chars for EPC-96) on screen and server.

Steps: 1. Enter 10 or 30 characters

Expected: Rule applied (error or warning). Same every time.

Actual: No RFID length rule. A 10-character RFID (E280117020) and a 30-character RFID (E2801170200000000000000000ABCD) were both saved without any warning. The Tagging Progress report only counts 24-character tags, so these assets will be missed there.

A11.  W-AST-010 — RFID with wrong characters

Module: Assets      Severity: Medium

What happens: BUG (Medium): RFID tag with symbols (XYZ!@#) is accepted. Allow only hex characters 0-9, A-F.

Steps: 1. Enter letters like G-Z or symbols

Expected: Error, or saved as typed if any text allowed. Confirm rule.

Actual: RFID "XYZ!@#" (not hexadecimal, has symbols) was saved without any warning (asset QA-TEST-AST-010). Confirm the rule with the team: RFID should be 24 hex characters.

A12.  W-AST-024 — Edit with required field cleared

Module: Assets      Severity: Medium

What happens: BUG (Medium): Edit Asset with empty name shows no message. After that, Change Location fails with 400 "Asset name is required". Validate the name on the Edit form.

Steps: 1. Clear Asset Name  2. Save

Expected: Error. Not saved.

Actual: Edit Asset, cleared Asset Name, clicked Save: nothing happens and no message is shown (the Add form shows "Asset Name is required" but Edit does not). Also found: after Cancel, the cleared name stays in memory - the next "Change Location" Save failed with "Asset name is required" (server 400) until the page was reloaded.

A13.  W-ATY-006 — Attribute without name

Module: Asset Types      Severity: Medium

What happens: BUG (Low): Attribute row with no name is silently dropped on save. Show "Attribute name is required".

Steps: 1. Add attribute row, leave name empty  2. Save

Expected: Error.

Actual: Left one attribute name empty and clicked Save. No error; the type was saved and the nameless attribute was silently dropped (only 3 of 4 attributes kept). User is not told.

A14.  W-ATY-012 — Type cannot be its own parent

Module: Asset Types      Severity: Medium

What happens: BUG (Medium): A type's own child is offered as its Parent. Remove the type itself and all its children from the Parent list, and block it on the server.

Steps: 1. Edit type, set parent = itself or its child

Expected: Not allowed.

Actual: Editing QA-TEST-Type-Parent: the type itself is not in the Parent list (good), but its own child "QA-TEST-Type-Parent › QA-TEST-Type-Child" IS offered as a parent. Choosing it would make a loop. (Not saved, to avoid breaking the tree.)

A15.  W-DSH-010 — Upload wrong file as map

Module: Dashboard      Severity: Medium

What happens: BUG (Medium): Map upload accepts a PDF. Allow only JPG/PNG/WebP and show an error for other files.

Steps: 1. Upload a PDF or EXE

Expected: Refused with message.

Actual: Chose a PDF (not-a-map.pdf) in the map upload. No error; it was accepted and saved as the map (broken image, Clear button shown) and stayed after reload. The file chooser only filters image/* but the app does not check the file. Removed after the test.

A16.  W-DSH-011 — Upload very large map

Module: Dashboard      Severity: Medium

What happens: BUG (Medium): 20 MB map gives no message; browser storage is full (QuotaExceededError). Add a size limit with a clear message, and save the map on the server instead of localStorage so all users/devices see it.

Steps: 1. Upload 20 MB image

Expected: Refused with size message.

Actual: Chose a 20 MB PNG. No message to the user, nothing happens. Browser console shows uncaught error: QuotaExceededError - setting rfid_dashboard_map_image exceeded the quota. Needs a size check with a clear message (and server-side storage).

A17.  W-FXR-005 — Invalid IP address

Module: Reader Setup – Fixed Reader      Severity: Medium

What happens: A fixed reader saved with an invalid IP address (octets over 255).

Steps: 1. IP 300.1.1.1 / abc

Expected: Error.

Actual: Invalid IP "999.999.1.280" (octets > 255) was ACCEPTED and saved on the reader - no IP-format validation.

A18.  W-FXR-007 — TX power out of range

Module: Reader Setup – Fixed Reader      Severity: Medium

What happens: A fixed reader saved with TX power 999 (no range check).

Steps: 1. TX power -5 or 100

Expected: Error; only reader range allowed.

Actual: TX Power 999 was accepted and saved (typical UHF max is ~30 dBm) - no range check on TX power.

A19.  W-LOC-015 — Delete location type in use

Module: Locations      Severity: Medium

What happens: BUG (Medium): A location type that is in use can be deleted after only a general warning. Block it or say how many locations use it.

Steps: 1. Delete

Expected: Blocked or warning.

Actual: QA-TEST-LocType was in use by QA-TEST-Loc-Child. Delete showed only a general warning ("Locations already using this type may need to be updated") and then deleted it. It does not say the type is in use or by which locations. Suggest blocking, or naming the locations.

A20.  W-RPT-006 — From after To

Module: Reports      Severity: Medium

What happens: Custom report accepts a From date later than the To date with no error.

Steps: 1. From 2026-12-08, To 2026-11-01  2. Apply

Expected: Error message. No wrong data.

Actual: Custom report with From (2026-12-08) after To (2026-11-01) and Apply: no error message shown; the app does not block an invalid date range.

A21.  W-RUL-008 — Stays At without duration

Module: Rules & Alerts      Severity: Medium

What happens: A "Stays At" rule saved with no duration entered.

Steps: 1. Stays At  2. Leave duration empty  3. Next

Expected: Error. Cannot go on (today Next moved on — check).

Actual: Stays At rule with the duration field left EMPTY advanced from Condition to Action & Save and could be saved - no validation that a duration is required.

A22.  W-RUL-009 — Negative or decimal duration

Module: Rules & Alerts      Severity: Medium

What happens: A "Stays At" rule saved with a negative duration (-5).

Steps: 1. Duration -5 or 1.5

Expected: Error.

Actual: Stays At rule saved with duration -5 (negative): "Rule created successfully". No numeric validation on the duration value (same gap as W-RUL-008).

A23.  W-RUL-012 — Inventory rule without count

Module: Rules & Alerts      Severity: Medium

What happens: An inventory rule advances to save with no count value.

Steps: 1. Leave Count empty  2. Next

Expected: Error.

Actual: Inventory rule advanced to Action & Save with no count value entered - appears to lack count validation. (Verify: a count field is shown but was not enforced.)

A24.  W-SEC-012 — Security headers

Module: Security      Severity: Medium

What happens: Dashboard response missing all security headers (HSTS, CSP, etc.).

Steps: 1. Check response headers (browser dev tools)

Expected: Content-Security-Policy, X-Frame-Options, Strict-Transport-Security, X-Content-Type-Options present.

Actual: Dashboard response has none of: Strict-Transport-Security, Content-Security-Policy, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy. Server: cloudflare.

A25.  W-SEC-018 — CORS rule

Module: Security      Severity: Medium

What happens: No security headers set (CSP, X-Frame-Options, nosniff, HSTS, Referrer-Policy); x-powered-by leaks Express.

Steps: 1. Call API from another website

Expected: Refused.

Actual: Security-header check on API/app responses: no CSP, X-Frame-Options, X-Content-Type-Options, Strict-Transport-Security, Referrer-Policy or Permissions-Policy headers are set, and "x-powered-by: Express" leaks the backend framework. These are missing hardening headers (clickjacking / MIME-sniff / HSTS / framework disclosure). CORS allow-origin is not emitted on same-origin requests, so the cross-origin CORS policy its

(shared evidence screenshot)

A26.  W-SET-002 — Change theme

Module: Settings      Severity: Medium

What happens: No theme / appearance setting exists in the build (feature not implemented).

Steps: 1. Pick Purple  2. Save

Expected: Theme changes for all users.

Actual: No theme / appearance setting exists in this build. Settings contains only Tag Management (Tag Types + Tag Recommendations); there is no theme selector or dark/light toggle anywhere in the app. Feature not implemented -> cannot be exercised.

(shared evidence screenshot)

A27.  W-SET-003 — Replace logo / favicon

Module: Settings      Severity: Medium

What happens: No logo / favicon upload exists in the build (feature not implemented).

Steps: 1. Replace with PNG under 5 MB  2. Save

Expected: New logo/favicon shown.

Actual: No logo/favicon upload exists in this build. There is no file-upload control in Settings or any header/branding area (0 file inputs found). Logo-replacement feature not implemented -> cannot be exercised.

(shared evidence screenshot)

A28.  W-SET-004 — Logo wrong type or over 5 MB

Module: Settings      Severity: Medium

What happens: Logo size/type rejection cannot be tested — there is no logo upload in the build.

Steps: 1. Upload PDF or 6 MB file

Expected: Refused.

Actual: Logo upload feature not implemented (no upload UI), so oversized/wrong-type rejection cannot be tested. Prepared test files (6 MB PNG, wrong-type .pdf) are on the QA PC but there is no control to upload them to.

(shared evidence screenshot)

A29.  W-SET-005 — SVG logo with script

Module: Settings      Severity: Medium

What happens: Logo SVG-script rejection cannot be tested — there is no logo upload in the build.

Steps: 1. Upload SVG containing script

Expected: Script does not run (file refused or cleaned).

Actual: Logo upload feature not implemented (no upload UI), so SVG-with-script rejection cannot be tested. Prepared qa_script.svg is on the QA PC but there is no control to upload it to.

(shared evidence screenshot)

A30.  W-SET-015 — Vendor wrong email / phone / website

Module: Settings      Severity: Medium

What happens: Vendor saved with an invalid email, phone and website (no format validation).

Steps: 1. Enter bad formats

Expected: Errors.

Actual: Vendor saved with invalid Email (notanemail), Phone (abcxyz) and Website (not a url) - no format validation on any of these. Email field is type=email but submission is not blocked.

B. Bugs from your manual testing (14) — no screenshots

#

Area

Observation

M1

Location Types

A location type can be saved empty (no data).

M2

Dashboard Map

With no transactions, the map shows everything duplicated.

M3

Trace History

Trace History issue (please confirm exact problem).

M4

Reports – Tagging Progress

Shows all tag counts instead of only the allowed-location tags.

M5

User Privileges

A privileged user (type+attributes+values+locations) sees NO assets after login.

M6

Bulk Upload – Attributes

Unclear how to upload an attribute data type in Asset Type bulk upload.

M7

Bulk Upload – List attr

Bulk-uploaded list-datatype attribute data not shown on the asset screen.

M8

Bulk Upload – Asset Type list

List-datatype values missing in the Asset Type view after bulk upload.

M9

Asset Types

Deleted asset type/attributes still appear as column headers.

M10

Unassigned Tags

Unassigned tags not shown in the tab even after a handheld scan.

M11

Login – No internet

No-internet login shows a failed error message.

M12

Audit Log

Only login is stored in the audit log; logout is not.

M13

Session – Two PCs

Same user on two PCs stays logged in on both.

M14

Role change

Super Admin changes own role to Normal but keeps Super Admin access.