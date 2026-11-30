# CampusKart UI → API Contract

Contract for porting the Express backend to Next.js route handlers. The preserved renderer `frontend/src/legacy/app.js` (1147 lines) must keep working unchanged, so every payload/response shape below is literal.

Sources:

- `frontend/src/legacy/app.js` — the UI renderer (line numbers quoted below are from this file).
- `frontend/src/legacy/api.js` — the browser client (91 lines).
- `backend/views.js` — response view helpers, used to confirm exact field names.
- `backend/api/*.js` — Express handlers, used for the Gaps section.
- `backend/server.js:35-38` — operation registry (`ROUTES` assembled from every module's `names`).

---

## 0. Transport contract (from `api.js` / `server.js`)

| Aspect | Contract | Source |
| --- | --- | --- |
| Base URL | `import.meta.env.VITE_API_BASE` or `"/campuskart"` | `api.js:8` |
| Endpoint | `POST ${BASE_URL}/api/<operationName>` | `api.js:59` |
| Method | always `POST` | `api.js:48` |
| Credentials | `credentials: "include"` (cookie `ck_session`) | `api.js:48` |
| Body | JSON `Content-Type: application/json`, **unless** payload has `photos` or `id_card`, then `multipart/form-data` | `api.js:47-57` |
| Multipart file keys | `photos` (repeated, 0–5 files), `id_card` (1 file) | `api.js:37-44`, `server.js:113` |
| Array values in multipart | appended once per element under the same key | `api.js:39-41` |
| Success | parsed JSON returned as-is (object, array, number) | `api.js:60-65, 88` |
| Error | `{ "error": "<message>" }`, thrown as `Error.message` | `api.js:71-73`, `server.js:131` |
| 401 | client wipes local session and throws `"Your session expired. Please log in again."`; `run()` redirects to `#/login` | `api.js:67-70`, `app.js:65, 260` |
| Unknown operation | HTTP 404 `{ "error": "Unknown call." }` | `server.js:118, 123` |
| Mutation success | `{ "ok": true }`; `run()` also treats `undefined` as success, and only checks truthiness | `resp.js:9`, `app.js:65` |
| `login` | response body is stored verbatim in `localStorage["ck_session"]` with an added `expires = Date.now() + 8h` | `api.js:9-10, 75-86` |
| `logout` / `deleteAccount` | client clears `localStorage["ck_session"]` after the call | `api.js:87` |
| Session cookie | `ck_session`; `Max-Age=28800` (8 h), `HttpOnly`, `SameSite=Lax` | `backend/api/auth.js:70` |

Notes that matter for the port:

1. The client decides JSON vs multipart by the presence of the **keys** `photos` / `id_card` in the payload (`api.js:47`), not by file count. A Next.js handler must therefore accept both content types for `createItem`, `createRental`, `register`.
2. All UI error handling expects the JSON key `error` (singular), not `message` (`api.js:72`).
3. The UI frequently ignores mutation responses (`run(() => …)` then re-renders), so any truthy JSON body works; but a `200` with `null` body would still be truthy-checked as `null` → falsy → "no toast"/no navigation in places that test `r`. See per-operation notes.
4. `BUNDLE_DISCOUNT = 40` is imported from `api.js` and is client-side only (`app.js:1, 891, 894`).

---

## 1. Operations

### 1.0 Shared response objects (confirmed against `backend/views.js`)

Every operation below is described in terms of these shapes. Extra fields may be present; the UI ignores them. Field names are exact.

#### 1.0.1 `Item` (itemToJson + itemJson) — `views.js:154-192, 378-394`

Always: `item_id`, `listing_id`, `item_name`, `name`, `description`, `item_condition`, `pickup_location`, `status`, `listed_on`, `seller_id`, `owner_id`, `category_id`, `category_name`, `cover`, `images[]`, `discount_percent`, `item_kind`, `original_price`, `selling_price`, `bundle_id`.

Kind-specific:

- `item_kind === "ACADEMIC"`: `subject_id`, `subject_name`, `branch_id`, `branch_code`, `target_semester`, `edition`.
- `item_kind === "GENERAL"`: `brand`, `age_in_months`.

Added by `itemJson` (list/detail responses): `image_count`, `fair: { low, suggested, high }`, `seller: TrustCard`, `relevance: { score, label, why[] } | null`, `last_price_drop_on`, `bundle: { bundle_id, bundle_name } | null`.

Added per operation: `is_new` (wishlist matches), `waiting` (myItems).

#### 1.0.2 `TrustCard` — `views.js:310-369`

`user_id`, `name`, `semester`, `branch`, `institute`, `verification_status`, `member_since`, `sales_count`, `rating_count`, `avg_rating` (null when none), `reply_hours` (null when none). `sellerCard` adds `reviews[]`, `items[]`.

#### 1.0.3 `Bundle` — `views.js:408-429`

`bundle_id`, `bundle_name`, `discount_percent`, `status`, `created_on`, `seller_id`, `items: Item[]`, `total_price`, `bundle_price`, `saving`, `seller: TrustCard`, `cover`.

#### 1.0.4 `Rental` — `views.js:475-514`

`rental_item_id`, `listing_id`, `rental_name`, `name`, `description`, `item_condition`, `pickup_location`, `status`, `listed_on`, `owner_id`, `category_id`, `category_name`, `cover`, `images[]`, `discount_percent` (always 0), `rate_per_day`, `deposit_amount`, `max_days`, `owner: TrustCard`, `booked: [{ start_date, end_date }]`.

#### 1.0.5 `Booking` — `views.js:520-555`

`booking_id`, `rental_item_id`, `renter_id`, `buyer_id`, `start_date`, `end_date`, `requested_on`, `status`, `handed_over_on`, `returned_on`, `damage_note`, `late_notified`, `rental_name`, `cover`, `owner_id`, `owner_name`, `renter_name`, `rental_days`, `total_rent`, `deposit_amount`, `rate_per_day`, `pickup_location`, `is_late`, `bill_id`.

#### 1.0.6 `Request` — `views.js:602-666`

Always: `request_id`, `buyer_id`, `request_type`, `message`, `offered_price`, `counter_price`, `counter_accepted`, `agreed_price`, `offered_item_id`, `item_id`, `bundle_id`, `status`, `decided_on`, `handover_location`, `handover_time`, `requested_on`, `expires_on`, `target: { kind, id, name, price, cover }`, `sold`, `bill_id`.

Buyer side (`myRequests`, `getItem.my_request`, `getBundle.my_request`): `seller: { user_id, name }`, `offered_item_name`, `pass` (string or `null`), `rated` (bool).

Seller side (`incomingRequests`): `buyer_name`, `buyer_semester`, `offered_item: { item_id, item_name, selling_price, status } | null`.

#### 1.0.7 `Notification` — `views.js:695-706`

`notification_id` (number), `user_id`, `type`, `text`, `link`, `created_on` (`"YYYY-MM-DD HH:MM:SS"`).

#### 1.0.8 `Meta` / `Settings` — `backend/api/auth.js:17-36`, `views.js:845-848`

`meta`: `branches[{ branch_id, branch_name, branch_code }]`, `categories[{ category_id, category_name, is_academic, is_rentable, parent_category_id }]`, `subjects[{ subject_id, subject_name, subject_code }]`, `institutes[{ institute_id, institute_name, institute_code }]`, `locations: string[]`, `settings: { farewell_banner }`.

`settings`: `{ farewell_banner: boolean }`.

### 1.1 Operation index

| # | Operation | `app.js` call line(s) | Route that uses it |
| --- | --- | --- | --- |
| 1 | `accountImpact` | 648 | `#/profile` |
| 2 | `activityLog` | 1128 | `#/admin/activity` |
| 3 | `addPhone` | 631 | `#/profile` |
| 4 | `addWish` | 134, 851 | any card heart; `#/wishlist` |
| 5 | `adminOversight` | 1120 | `#/admin/oversight` |
| 6 | `adminOverview` | 1067 | `#/admin` / `#/admin/dashboard` |
| 7 | `adminRemoveBundle` | 1124 | `#/admin/oversight` |
| 8 | `adminRemoveRental` | 1123 | `#/admin/oversight` |
| 9 | `adminReports` | 1093 | `#/admin/reports` |
| 10 | `adminUsers` | 1103 | `#/admin/users` |
| 11 | `adminVerifications` | 1080 | `#/admin/verifications` |
| 12 | `bill` | 868 | `#/bill/:id` |
| 13 | `cancelBooking` | 1037 (dynamic) | `#/my-rentals?tab=renter` |
| 14 | `cancelRequest` | 819 | `#/requests` |
| 15 | `changePassword` | 633 | `#/profile` |
| 16 | `clearoutApply` | 863 | `#/clearout` |
| 17 | `clearoutPreview` | 856 | `#/clearout` |
| 18 | `createBundle` | 903 | `#/bundle/new` |
| 19 | `createItem` | 762 | `#/sell` |
| 20 | `createRental` | 1003 | `#/rent/new` |
| 21 | `decideRental` | 1037 (dynamic) | `#/my-rentals?tab=owner` |
| 22 | `decideRequest` | 824 | `#/requests?tab=inbox` |
| 23 | `deleteAccount` | 673 | `#/profile` |
| 24 | `fairPrice` | 694 | `#/sell`, `#/sell/:id` |
| 25 | `fraudFlags` | 1111 | `#/admin/fraud` |
| 26 | `getBundle` | 916 | `#/bundle/:id` |
| 27 | `getItem` | 373, 709 | `#/item/:id`, `#/sell/:id` |
| 28 | `getRental` | 958 | `#/rental/:id` |
| 29 | `handoverRental` | 1037 (dynamic) | `#/my-rentals?tab=owner` |
| 30 | `home` | 267 | `#/` |
| 31 | `incomingRequests` | 811 | `#/requests?tab=inbox` |
| 32 | `listBundles` | 307 | `#/browse?tab=bundles` |
| 33 | `listItems` | 326 | `#/browse` |
| 34 | `listRentals` | 315 | `#/browse?tab=rent` |
| 35 | `login` | 498 | `#/login` |
| 36 | `logout` | 119 | header, every route |
| 37 | `markSold` | 827 | `#/requests?tab=inbox` |
| 38 | `meta` | 230 | every route (cached in `META`) |
| 39 | `myBundles` | 909 | `#/my-bundles` |
| 40 | `myItems` | 768, 886 | `#/my-listings`, `#/bundle/new` |
| 41 | `myRentals` | 1029 | `#/my-rentals` |
| 42 | `myRequests` | 811 | `#/requests` |
| 43 | `notifications` | 97 | header bell, every route |
| 44 | `profile` | 145, 609 | banner strip, `#/profile` |
| 45 | `rate` | 820 | `#/requests` |
| 46 | `register` | 599 | `#/register` |
| 47 | `removePhone` | 632 | `#/profile` |
| 48 | `removeWish` | 133, 852 | any card heart; `#/wishlist` |
| 49 | `report` | 405 | `#/item/:id` |
| 50 | `requestRental` | 980 | `#/rental/:id` |
| 51 | `resolveReport` | 1097 | `#/admin/reports` |
| 52 | `respondCounter` | 817, 818 | `#/requests` |
| 53 | `returnRental` | 1038 | `#/my-rentals?tab=owner` |
| 54 | `reviewFlag` | 1114 | `#/admin/fraud` |
| 55 | `sellerCard` | 421 | `#/seller/:id` |
| 56 | `semesterKit` | 832 | `#/kit` |
| 57 | `sendRequest` | 416, 927 | `#/item/:id`, `#/bundle/:id` |
| 58 | `setActive` | 1107 | `#/admin/users` |
| 59 | `setSettings` | 1136 | `#/admin/settings` |
| 60 | `settings` | 141, 1133 | every route (strip), `#/admin/settings` |
| 61 | `updateItem` | 722 | `#/sell/:id` |
| 62 | `updateProfile` | 630 | `#/profile` |
| 63 | `verifyStudent` | 1086 | `#/admin/verifications` |
| 64 | `withdrawBundle` | 912 | `#/my-bundles` |
| 65 | `withdrawItem` | 404, 775 | `#/item/:id`, `#/my-listings` |
| 66 | `withdrawRental` | 1039 | `#/my-rentals?tab=listings` |
| 67 | `wishlist` | 98, 135, 842 | header, card hearts, `#/wishlist` |

### 1.2 Operation details

#### `accountImpact`
- **Call:** `648 │ impact = await api("accountImpact");` — no payload (JSON `{}`).
- **Response read:**
  ```js
  650 │ if (!impact.allowed) {
  655 │ const closing = tallyLines(impact.closing, CLOSE_LABEL), erasing = tallyLines(impact.erasing, ERASE_LABEL)
  657 │ box.innerHTML = `<div class="strip ${impact.real_delete ? "bad" : "warn"}` …
  658 │ ${impact.real_delete ? … : …}
  ```
- **Fields:** `allowed` (bool), `real_delete` (bool), `closing` (object keyed by `listings`, `bundles`, `rentals`, `requests`, `bookings`), `erasing` (object keyed by `phone_numbers`, `wishes`, `recommendations`, `verification_records`, `reports`, `flags`, `offers`). Counts are read via `tallyLines(counts, labels)` → `Object.keys(labels).filter(k => (counts && counts[k]) > 0)` (`640-642`).
- **Notes:** `impact.closing`/`erasing` must be objects (not arrays); a missing key is tolerated but hides that line.
- **Screen:** `#/profile` (delete panel opened by `#dzopen`, `634`).

#### `activityLog`
- **Call:** `1128 │ const log = await api("activityLog");` — no payload.
- **Response read:**
  ```js
  1129 │ log.map(l => `<tr><td>${fmt(l.performed_at)}</td><td>${esc(l.admin_name)}</td><td>${chip("", nice(l.action))}</td><td>${esc(nice(l.target_type))} ${esc(l.target_id)}</td><td>${esc(l.remark)}</td></tr>`)
  ```
- **Fields (array):** `performed_at`, `admin_name`, `action`, `target_type`, `target_id`, `remark`. (`log_no`, `admin_id` are returned but unread.)
- **Screen:** `#/admin/activity`.

#### `addPhone`
- **Call:** `631 │ api("addPhone", formData(f))`
- **Payload (JSON, from `#phf`):** `phone_no`.
- **Response:** none read; success only (toast at `631`).
- **Screen:** `#/profile`.

#### `addWish`
Two call sites with different payloads.
- **Heart button:** `134 │ api("addWish", { keyword: String(h.dataset.name).slice(0, 40), max_price: h.dataset.price })`
  - Payload keys: `keyword` (string, ≤ 40 chars), `max_price` (string from `data-price`, i.e. the item's `selling_price`).
- **Wishlist form:** `851 │ api("addWish", formData(e.target))`
  - Payload keys from `#wf`: `keyword`, `subject_id`, `category_id`, `max_price` (empty strings allowed; empty selects submit `""`).
- **Response:** none read; success just triggers a re-read of `wishlist` (`135`) or navigation (`851`). After the heart call the UI re-fetches the list and matches on `wishKey(x.keyword)` to get `wish_id`:
  ```js
  135 │ const list = await api("wishlist").catch(() => []); const w = list.find(x => wishKey(x.keyword) === key); if (w) WISHED[key] = w.wish_id;
  ```
- **Screens:** every item card (`.heart` delegated handler, `127-136`); `#/wishlist`.

#### `adminOversight`
- **Call:** `1120 │ const d = await api("adminOversight");` — no payload.
- **Response read:**
  ```js
  1121 │ d.rentals.map(r => … r.rental_item_id … r.rental_name … r.owner_name … chip(r.status) … r.damage_notes.map(n => n.note … n.renter_name … n.returned_on) …)
  1122 │ d.bundles.map(b => … b.bundle_id … b.bundle_name … b.seller_name … b.items.length … b.bundle_price …)
  ```
- **Fields:** `rentals[]` = `Rental` + `owner_name` + `damage_notes: [{ note, renter_name, returned_on }]`; `bundles[]` = `Bundle` + `seller_name`.
- **Screen:** `#/admin/oversight`.

#### `adminOverview`
- **Call:** `1067 │ const o = await api("adminOverview");` — no payload.
- **Response read:**
  ```js
  1069 │ ${o.students}
  1070 │ ${o.items_on_sale}
  1071 │ ${o.items_sold}
  1072 │ ${money(o.value_sold)}
  1073 │ ${o.open_reports}
  1074 │ ${o.pending_verifications}
  1075 │ ${o.open_flags}
  1076 │ barRows(o.by_category) … barRows(o.by_status)
  ```
  `barRows` reads `r.name` and `r.count` (`1055`).
- **Fields:** `students`, `items_on_sale`, `items_sold`, `value_sold`, `open_reports`, `pending_verifications`, `open_flags`, `by_category: [{ name, count }]`, `by_status: [{ name, count }]`.
- **Screen:** `#/admin` (defaults `section = "dashboard"`, `257`; `viewAdmin` maps `dashboard` → `adminDashboard`, `1061`).

#### `adminRemoveBundle`
- **Call:** `1124 │ api("adminRemoveBundle", { bundle_id: b.dataset.rb })`
- **Payload:** `bundle_id` (string id from `data-rb`).
- **Response:** none read; success re-routes.
- **Screen:** `#/admin/oversight`.

#### `adminRemoveRental`
- **Call:** `1123 │ api("adminRemoveRental", { rental_item_id: b.dataset.rr })`
- **Payload:** `rental_item_id` (string from `data-rr`).
- **Response:** none read.
- **Screen:** `#/admin/oversight`.

#### `adminReports`
- **Call:** `1093 │ const all = await api("adminReports")` — no payload.
  ```js
  1093 │ const all = await api("adminReports"), show = parseHash().q.all === "1" ? all : all.filter(r => r.status === "OPEN");
  1094 │ all.filter(r => r.status === "OPEN").length … all.length
  1095 │ r.item_id … r.item_name … r.item_status … r.seller_name … r.reporter_name … r.reported_on … r.reason … r.details … r.action_taken
  1096 │ r.report_id … r.status
  ```
- **Fields (array):** `report_id`, `reporter_id`, `item_id`, `reason`, `details`, `reported_on`, `status`, `resolved_by`, `resolved_on`, `action_taken`, `item_name`, `item_status`, `seller_name`, `reporter_name`. UI reads all except `reporter_id`, `resolved_by`, `resolved_on`.
- **Screen:** `#/admin/reports` (`?all=1` shows everything client-side).

#### `adminUsers`
- **Call:** `1103 │ const q = parseHash().q.q || "", us = await api("adminUsers", { q });`
- **Payload:** `q` (search string; `""` when absent).
- **Response read:**
  ```js
  1105 │ us.map(u => … u.name … u.email … u.college_id … u.semester … chip(u.verification_status) … u.is_active … u.user_id …)
  ```
- **Fields (array):** `user_id`, `name`, `email`, `is_active` (bool), `verification_status`, `college_id`, `semester`.
- **Screen:** `#/admin/users` (`?q=` in hash).

#### `adminVerifications`
- **Call:** `1080 │ const v = await api("adminVerifications");` — no payload.
- **Response read:**
  ```js
  1081 │ esc(s.email) … esc(s.institute_code) … esc(s.branch_code) … s.year … s.semester
  1081 │ esc(s.college_id) … esc(s.name_on_id) … esc(s.gender) … s.age
  1082 │ v.pending.map(s => … s.name … s.remarks … s.user_id …)
  1084 │ v.verified.map(s => … s.name … s.email … s.institute_code … s.branch_code … s.college_id … s.verification_method … s.user_id …)
  1085 │ v.rejected.map(s => … s.name … s.email … s.remarks … s.user_id …)
  ```
- **Fields:** `{ pending: Student[], verified: Student[], rejected: Student[] }`; `Student` = `studentJson` fields (1.0.1-style: `user_id`, `first_name`, `last_name`, `name`, `email`, `role`, `is_active`, `registered_on`, `college_id`, `name_on_id`, `gender`, `age`, `year`, `semester`, `verification_status`, `verification_method`, `remarks`, `branch_id`, `branch_code`, `institute_id`, `institute_code`, `id_card_path`).
- **Screen:** `#/admin/verifications`.

#### `bill`
- **Call:** `868 │ const b = await api("bill", { bill_id: id })`
- **Payload:** `bill_id` (string from `#/bill/:id`).
- **Response read:**
  ```js
  868 │ const b = await api("bill", { bill_id: id }), total = b.lines.reduce((a, l) => a + l.price, 0);
  869 │ const sale = b.kind === "SALE", discount = sale && b.discount_percent ? total - b.amount : 0;
  871 │ esc(b.bill_no) … fmt(b.issued_on)
  873 │ sale ? "Buyer" : "Renter" … esc(b.buyer) … esc(b.buyer_email) … esc(b.seller) … esc(b.seller_email)
  874 │ b.lines.map(l => … esc(l.name) … money(l.price))
  875 │ b.discount_percent
  876 │ b.swapped_for
  877 │ money(b.amount)
  878 │ b.deposit_amount != null
  879 │ sale ? fmt(b.date) : b.date … esc(b.place) … b.damage_note
  881 │ b.buyer_emailed_on … b.seller_emailed_on
  ```
- **Fields:** `bill_id`, `bill_no`, `issued_on`, `amount`, `deposit_amount` (null allowed), `pdf_path`, `buyer_emailed_on` (null allowed), `seller_emailed_on` (null allowed), `request_id`, `booking_id`, `kind` (`"SALE"` / `"RENTAL"`), `buyer`, `seller`, `buyer_email`, `seller_email`, `lines: [{ name, price }]`, `title`, `place`, `date`, `request_type`, `swapped_for` (null allowed), `discount_percent` (SALE only; RENTAL omits it), `damage_note` (RENTAL only).
- **Screens:** `#/bill/:id`, reached from `#/requests` (`789`), `#/my-rentals` (`1025`), notification links (`views.js:832`).

#### `cancelBooking`
- **Call (dynamic name):** `1037 │ api(b.dataset.a, { booking_id: b.dataset.bk, decision: b.dataset.v })` where the button sets `data-a="cancelBooking"` (`1024`).
- **Payload:** `booking_id`, `decision` (`undefined` for this button — `data-v` is not set; `JSON.stringify` drops the key).
- **Response:** none read; truthy body triggers `route()`.
- **Screen:** `#/my-rentals` (`tab=renter`), bookings in `PENDING`/`ACCEPTED`.

#### `cancelRequest`
- **Call:** `819 │ api("cancelRequest", { request_id: b.dataset.cx })`
- **Payload:** `request_id` (string from `data-cx`).
- **Response:** none read.
- **Screen:** `#/requests?tab=mine` for `PENDING`/`COUNTERED` requests (`791`).

#### `changePassword`
- **Call:** `633 │ api("changePassword", formData(f))`
- **Payload (from `#pwf`):** `old_password`, `new_password`.
- **Response:** none read; success resets the form (`633`).
- **Screen:** `#/profile`.

#### `clearoutApply`
- **Call:** `863 │ api("clearoutApply", { item_ids: ids })`
- **Payload:** `item_ids` — **JSON array of strings** collected from checked rows (`861`: `$$("input[data-id]:checked").map(c => c.dataset.id)`).
- **Response:** none read (`updated` returned by backend is ignored).
- **Screen:** `#/clearout`.

#### `clearoutPreview`
- **Call:** `856 │ const pv = await api("clearoutPreview"), el = pv.filter(x => x.eligible);` — no payload.
- **Response read:**
  ```js
  856 │ const pv = await api("clearoutPreview"), el = pv.filter(x => x.eligible);
  858 │ x.item_id … x.eligible … x.item_name … x.days_listed … x.original_price … x.current_price … x.new_price … x.floor_price … x.reason
  ```
- **Fields (array):** `item_id`, `item_name`, `original_price`, `current_price`, `new_price`, `floor_price`, `eligible` (bool), `reason` (string, `""` when eligible), `days_listed`.
- **Screen:** `#/clearout`.

#### `createBundle`
- **Call:** `903 │ api("createBundle", { bundle_name: f.bundle_name.value, item_ids: ids })`
- **Payload:** `bundle_name` (string), `item_ids` (**JSON array of strings**, from checked checkboxes named `item_ids`, `900`).
- **Response read:** `904 │ if (r && r.bundle_id) go("#/bundle/" + r.bundle_id);`
- **Field needed:** `bundle_id`.
- **Screen:** `#/bundle/new`.

#### `createItem`
- **Call:** `762 │ api("createItem", { ...formData(f), photos: pp.files, cover: pp.cover })`
- **Transport:** multipart/form-data (payload contains `photos`).
- **Payload keys:**
  - Always: `category_id`, `item_name`, `description`, `item_condition`, `pickup_location`, `original_price`, `selling_price`.
  - `item_kind` is **not sent**; the kind is implied by the chosen category (`drawKind`, `739-749`). The form's kind toggle only swaps which extra fields exist in the DOM.
  - Academic fields (when the “Academic item” segment is active): `subject_id`, `branch_id`, `target_semester`, `edition`.
  - General fields: `brand`, `age_in_months`.
  - Files: `photos` (repeated `File`, 3–5), `cover` (integer index of the cover photo, `pp.cover`).
- **Response read:** `763 │ btn.disabled = false; if (r && r.item_id) go("#/item/" + r.item_id);`
- **Field needed:** `item_id`.
- **Screen:** `#/sell`.

#### `createRental`
- **Call:** `1003 │ api("createRental", { ...formData(f), photos: pp.files, cover: pp.cover })`
- **Transport:** multipart/form-data.
- **Payload keys (from `#rf`):** `category_id`, `rental_name`, `description`, `item_condition`, `pickup_location`, `rate_per_day`, `deposit_amount`, `max_days`; files `photos` (repeated, 3–5), `cover` (index).
- **Response read:** `1004 │ if (r && r.rental_item_id) go("#/rental/" + r.rental_item_id);`
- **Field needed:** `rental_item_id`.
- **Screen:** `#/rent/new`.

#### `decideRental`
- **Call (dynamic name):** `1037 │ api(b.dataset.a, { booking_id: b.dataset.bk, decision: b.dataset.v })` with `data-a="decideRental"` and `data-v="ACCEPT" | "REJECT"` (`1021`).
- **Payload:** `booking_id`, `decision` (`"ACCEPT"` / `"REJECT"`).
- **Response:** none read; truthy triggers `route()`.
- **Screen:** `#/my-rentals?tab=owner`, `PENDING` bookings.

#### `decideRequest`
- **Call:** `824 │ api("decideRequest", { request_id: f.dataset.id, decision, ...formData(f) })`
- **Payload keys:** `request_id`, `decision` (`"ACCEPT"` / `"COUNTER"` / `"REJECT"`, read from the submit button's `value`, `822`), plus the form fields from `form.decide` (`801`): `handover_location`, `handover_time`, `counter_price` (only present/needed for `COUNTER`; empty for other decisions).
- **Response:** none read; success re-routes.
- **Screen:** `#/requests?tab=inbox`, `PENDING` requests.

#### `deleteAccount`
- **Call:** `673 │ api("deleteAccount", { password: f.elements.password.value })`
- **Payload:** `password` only. The typed confirmation (`confirm`) is **not** sent.
- **Response read:**
  ```js
  675 │ if (r && r.deleted !== undefined) closedAccount(r);
  680 │ const lines = tallyLines(r.closed, CLOSE_LABEL).concat(tallyLines(r.erased, ERASE_LABEL));
  682 │ esc(r.message)
  ```
- **Fields:** `deleted` (bool), `message` (string), `closed` (object; keys `listings`, `bundles`, `rentals`, `requests`, `bookings`), `erased` (object; keys `phone_numbers`, `wishes`, `recommendations`, `verification_records`, `reports`, `flags`, `offers`).
- **Note:** `r.deleted !== undefined` means the response **must always include the `deleted` key** (both `true` and `false` are handled).
- **Screen:** `#/profile`.

#### `fairPrice`
- **Call:** `694 │ api("fairPrice", { original_price: op, item_condition: cond, age_in_months: getAge() })`
- **Payload:** `original_price` (number), `item_condition` (`NEW|GOOD|FAIR|POOR`), `age_in_months` (number).
- **Response read:**
  ```js
  696 │ const key = g.low + "-" + g.high + "-" + g.suggested;
  699 │ money(g.low) … money(g.high) … money(g.suggested)
  700 │ form.elements.selling_price.value = g.suggested;
  ```
- **Fields:** `low`, `suggested`, `high` (numbers).
- **Screens:** `#/sell` live preview (`fairPanel`, `689-704`), `#/sell/:id` edit form (`720`).

#### `fraudFlags`
- **Call:** `1111 │ const fs = await api("fraudFlags")` — no payload.
- **Response read:**
  ```js
  1112 │ fs.map(f => … f.student_name … f.is_active … f.semester … why[f.reason] … fmt(f.raised_on) … chip(f.status) … f.note …)
  1113 │ f.status === "OPEN" … f.flag_id …
  ```
- **Fields (array):** `flag_id`, `student_id`, `reason` (`REPEATED_REPORTS|MANY_REJECTIONS|PRICE_ABOVE_GUIDE|OTHER`), `raised_on`, `status` (`OPEN|CLEARED|BLOCKED`), `note`, `reviewed_by`, `reviewed_on`, `student_name`, `is_active`, `semester`.
- **Screen:** `#/admin/fraud`.

#### `getBundle`
- **Call:** `916 │ const d = await api("getBundle", { bundle_id: id }), b = d.bundle, u = me(), mine = d.my_request, own = u && u.user_id === b.seller_id, student = u && u.role === "STUDENT";`
- **Payload:** `bundle_id` (string from `#/bundle/:id`).
- **Response read:**
  ```js
  916 │ d.bundle … d.my_request … b.seller_id … u.user_id
  917 │ b.status … mine.status
  918 │ b.bundle_name
  919 │ b.items.map(i => … i.item_id … i.item_name … i.cover … i.selling_price)
  920 │ chip(b.status) … b.discount_percent … b.items.length
  921 │ b.bundle_price … b.total_price … b.saving
  922 │ b.items … b.total_price … b.discount_percent … b.saving … b.bundle_price
  923 │ sellerBlock(b.seller)
  924 │ b.status
  925 │ mine.status … mine.pass … mine.handover_location … mine.handover_time
  927 │ b.bundle_id
  ```
- **Fields:** `bundle` = `Bundle` (1.0.3), `my_request` = buyer-side `Request | null` (1.0.6; `pass` is nulled by the backend unless `status === "ACCEPTED"` and the bundle is not `SOLD`, `bundles.js:44`).
  `sellerBlock` additionally reads `b.seller.name`, `b.seller.user_id`, `b.seller.verification_status`, `b.seller.avg_rating`, `b.seller.sales_count`, `b.seller.reply_hours`, `b.seller.institute`, `b.seller.semester` (`363-364`).
- **Screen:** `#/bundle/:id`.

#### `getItem`
- **Calls:** `373 │ api("getItem", { item_id: id })` (detail page) and `709 │ api("getItem", { item_id: editId })` (edit form).
- **Payload:** `item_id` (string from the hash segment).
- **Response read (detail page, `372-418`):**
  ```js
  373 │ const d = await api("getItem", { item_id: id }), i = d.item, u = me(), student = …, own = u && u.user_id === i.seller_id, mine = d.my_request;
  374 │ i.status … i.bundle
  379 │ i.status … i.item_id … i.item_id
  380 │ i.bundle.bundle_id … i.bundle.bundle_name
  381 │ i.status
  383 │ mine.status … mine.request_type … mine.offered_price … mine.counter_price
  385 │ mine.status … mine.pass … mine.handover_location … mine.handover_time
  386 │ mine.status
  387 │ i.category_name
  388 │ i.images … i.item_name … i.status
  389 │ i.status … i.category_name … i.item_kind … i.relevance.score … i.relevance.label
  390 │ i.selling_price … i.original_price … i.discount_percent
  391 │ fairBar(i) → i.fair.low … i.fair.high … i.fair.suggested … i.original_price … i.selling_price
  392 │ i.description
  393 │ i.item_condition … i.pickup_location … i.listed_on
  394 │ i.item_kind … i.subject_name … i.branch_code … i.target_semester … i.edition … i.brand … i.age_in_months
  395 │ i.relevance.why.map(w => …)
  396 │ sellerBlock(i.seller)
  402 │ d.log.map(l => … l.changed_at … l.old_status … l.new_status … l.remark)
  411 │ d.swap_choices.length … opts(d.swap_choices, "item_id", "item_name", "")
  416 │ i.item_id
  ```
- **Response fields:** `item` (`Item` 1.0.1, **must include** `fair`, `seller`, `relevance`, `bundle`, `images`, `discount_percent`), `my_request` (buyer-side `Request | null`), `swap_choices: [{ item_id, item_name, selling_price }]`, `log: [{ item_id, log_no, old_status, new_status, changed_at, changed_by, remark }]`.
- **Edit-form use (`709-722`):** `d.item.item_name`, `description`, `original_price`, `selling_price`, `item_condition`, `pickup_location`, `age_in_months`, `seller_id`, `status`, `item_id`.
- **Screens:** `#/item/:id`, `#/sell/:id`.

#### `getRental`
- **Call:** `958 │ const d = await api("getRental", { rental_item_id: id }), r = d.rental, u = me(), own = u && u.user_id === r.owner_id, student = …;`
- **Payload:** `rental_item_id` (string from `#/rental/:id`).
- **Response read:**
  ```js
  958 │ d.rental … r.owner_id
  959 │ r.status
  960 │ r.category_name
  961 │ r.images … r.rental_name
  962 │ r.status … r.category_name … r.item_condition
  963 │ r.rate_per_day
  964 │ r.description
  965 │ r.deposit_amount … r.max_days … r.pickup_location
  966 │ sellerBlock(r.owner, "Owner")
  968 │ d.my_bookings.map(b => … b.start_date … b.end_date … chip(b.status))
  973 │ r.booked … r.max_days
  976 │ r.max_days
  977 │ r.rate_per_day … r.deposit_amount
  980 │ r.rental_item_id
  ```
- **Fields:** `rental` = `Rental` (1.0.4, including `owner` and `booked`), `my_bookings` = `Booking[]` (1.0.5).
- **Screen:** `#/rental/:id`.

#### `handoverRental`
- **Call (dynamic name):** `1037 │ api(b.dataset.a, { booking_id: b.dataset.bk, decision: b.dataset.v })` with `data-a="handoverRental"` (`1022`).
- **Payload:** `booking_id`, plus `decision: undefined` (dropped by `JSON.stringify`).
- **Response:** none read; truthy triggers `route()`.
- **Screen:** `#/my-rentals?tab=owner`, `ACCEPTED` bookings.

#### `home`
- **Call:** `267 │ const u = me(), h = await api("home");` — no payload.
- **Response read:**
  ```js
  275 │ h.stats.items … h.stats.bundles … h.stats.rentals
  277 │ h.just_listed.slice(0, 4).map(itemCard) … h.stats.items
  278 │ h.stats.bundles … h.stats.rentals
  288 │ const feed = (h.picked && h.picked.length) ? h.picked : [];
  292 │ h.kit.covered … h.kit.total … h.kit.total
  294 │ h.wishes.new_matches … h.wishes.new_matches === 1
  295 │ h.wishes.count
  298 │ feed.map(i => … i.relevance.why.map(w => …))
  300 │ h.just_listed.slice(0, 4).map(itemCard)
  ```
- **Fields:** `stats: { items, bundles, rentals }` (numbers), `just_listed: Item[]`, `picked?: Item[]` (each with a non-null `relevance`), `kit?: { covered, total }`, `wishes?: { count, new_matches }`. `picked`, `kit`, `wishes` are only present for a logged-in student; `viewHome` reads them only after the `u.role === "ADMIN"` early return (`287`).
- **Unauthenticated use:** only `h.stats.*` and `h.just_listed` are touched (`275-284`).
- **Screen:** `#/` (`viewHome`, `266-301`).

#### `incomingRequests`
- **Call:** `811 │ const [mine, inc] = await Promise.all([api("myRequests"), api("incomingRequests")]);` — no payload.
- **Response read (seller cards, `794-807`):**
  ```js
  795 │ r.request_type … r.offered_price … r.target.price … r.counter_accepted … r.counter_price … r.offered_item.item_id … r.offered_item.item_name … r.offered_item.selling_price
  796 │ r.status
  797 │ r.request_type … r.counter_price
  798 │ r.request_id
  799 │ r.target.price
  802 │ r.status … r.counter_price
  803 │ r.status … r.sold … r.handover_location … r.handover_time … r.request_id
  804 │ r.sold … r.status … r.bill_id
  805 │ r.target.kind … r.target.id … r.target.name
  806 │ r.buyer_id … r.buyer_name … r.buyer_semester … r.requested_on
  807 │ r.status … r.request_type … r.message
  812 │ inc.filter(r => r.status === "PENDING").length
  814 │ inc.length
  ```
- **Fields:** seller-side `Request[]` (1.0.6). `offered_item` is only dereferenced for `request_type === "SWAP"`.
- **Screen:** `#/requests?tab=inbox` (`viewRequests`, `810-829`).

#### `listBundles`
- **Call:** `307 │ const r = await api("listBundles", q);`
- **Payload:** the whole hash query object `q` (`parseHash().q`, `77-81`) — arbitrary keys pass through; the UI itself produces `tab`, `q`, `page`, and copies prior filters via `qs({ ...q, page: n })` (`310`). The backend only reads `q` and `page`.
- **Response read:**
  ```js
  310 │ r.items.length … r.items.map(bundleCard) … pager(r.page, r.pages, …)
  ```
  `bundleCard` (`192-196`) reads `b.cover`, `b.bundle_name`, `b.discount_percent`, `b.seller` (TrustCard), `b.bundle_id`, `b.items.length`, `b.saving`, `b.bundle_price`, `b.total_price`.
- **Fields:** paged envelope `{ items: Bundle[], total, page, pages }` (1.0.3; `views.js:670-683`).
- **Screen:** `#/browse?tab=bundles`.

#### `listItems`
- **Call:** `326 │ const student = u && u.role === "STUDENT", r = await api("listItems", q);`
- **Payload:** the hash query `q`. Keys the UI produces (`303-345`): `q`, `kind` (`ACADEMIC|GENERAL|""`), `branch_id`, `semester`, `subject_id`, `condition` (`NEW|GOOD|FAIR|POOR|""`), `min_price`, `max_price`, `pickup`, `sort` (`match|new|price_asc|price_desc|""`), `category_id`, `page`, and `tab` (irrelevant for items). Empty values are stripped by `qs` before navigation (`19`).
- **Response read:**
  ```js
  329 │ ${pluralize(r.total, "item")} found
  342 │ r.items.length … r.items.map(itemCard) … pager(r.page, r.pages, …)
  ```
  `itemCard` (`184-191`) reads `i.relevance.score`, `i.relevance.label`, `i.bundle`, `i.status`, `i.item_condition`, `i.cover`, `i.item_name`, `i.seller` (TrustCard: `institute`, `avg_rating`, `verification_status`), `i.item_id`, `i.description`, `i.selling_price`, `i.original_price`, `i.category_name`. `heartBtn` (`183`) reads `i.item_name`, `i.selling_price`.
- **Fields:** paged envelope `{ items: Item[], total, page, pages }`.
- **Screen:** `#/browse` (default items tab).

#### `listRentals`
- **Call:** `315 │ const r = await api("listRentals", q), cats = META.categories.filter(c => c.is_rentable);`
- **Payload:** hash query `q`; UI keys: `tab=rent`, `q`, `category_id`, `max_rate`, `sort` (`""` or `price_asc`), `page`.
- **Response read:**
  ```js
  321 │ r.items.length … r.items.map(rentalCard) … pager(r.page, r.pages, …)
  ```
  `rentalCard` (`197-201`) reads `r.cover`, `r.rental_name`, `r.status`, `r.owner` (TrustCard), `r.rental_item_id`, `r.deposit_amount`, `r.max_days`, `r.rate_per_day`.
- **Fields:** paged envelope `{ items: Rental[], total, page, pages }` (1.0.4).
- **Screen:** `#/browse?tab=rent`.

#### `login`
- **Call:** `498 │ const r = await run(() => api("login", formData(f)));`
- **Payload (JSON, from `#lf`):** `email`, `password`.
- **Response read in `app.js`:**
  ```js
  499 │ if (r) go(r.role === "ADMIN" ? "#/admin" : "#/");
  ```
  Field: `role`.
- **Response stored by the client:** the **entire body** is written to `localStorage["ck_session"]` plus `expires` (`api.js:75-86`). Therefore the body must include every field `session()` consumers read — see §2.
- **Screen:** `#/login`.

#### `logout`
- **Call:** `119 │ const lo = $("#logout"); if (lo) lo.onclick = async () => { await run(() => api("logout")); go("#/"); };`
- **Payload:** none.
- **Response:** none read; the client clears the session on this operation name (`api.js:87`).
- **Screen:** header account menu, every route.

#### `markSold`
- **Call:** `827 │ api("markSold", { request_id: f.dataset.id, pass: f.elements.pass.value })`
- **Payload:** `request_id`, `pass` (string of exactly 4 digits, validated client-side at `826`).
- **Response read:** `828 │ if (r && r.bill_id) go("#/bill/" + r.bill_id);`
- **Field needed:** `bill_id`.
- **Screen:** `#/requests?tab=inbox`, `ACCEPTED` and not-yet-sold requests (`803`).

#### `meta`
- **Call:** `230 │ if (!META) META = await api("meta");` — no payload, fetched once and cached in module-level `META` (`8`).
- **Response read (across the renderer):**
  ```js
  171 │ META.categories.map((c, n) => … c.category_id … c.category_name
  315 │ META.categories.filter(c => c.is_rentable)
  333 │ META.branches.filter(b => b.branch_code !== "ALL") … opts(…, "branch_id", "branch_code", …)
  335 │ META.subjects … opts(…, "subject_id", "subject_name", …)
  338 │ META.locations.map(l => ({ v: l, l }))
  341 │ META.categories.map(c => catLink(c.category_id, c.category_name))
  561 │ META.institutes … opts(…, "institute_id", "institute_name", …)
  562 │ META.branches.filter(b => b.branch_code !== "ALL") … opts(…, "branch_id", "branch_name", …)
  707 │ const loc = META.locations;
  740 │ META.categories.filter(c => c.is_academic === (kind === "ACADEMIC"))
  742 │ META.subjects
  743 │ META.branches
  799 │ META.locations.map(l => ({ v: l, l }))
  846 │ META.subjects
  847 │ META.categories
  984 │ META.categories.filter(c => c.is_rentable)
  987 │ cats
  991 │ META.locations
  ```
- **Fields:** see §3.1.
- **Screens:** every route (`route()` calls it before dispatch).

#### `myBundles`
- **Call:** `909 │ const bs = await api("myBundles");` — no payload.
- **Response read:**
  ```js
  911 │ bs.map(b => … b.bundle_id … b.bundle_name … b.items.length … b.bundle_price … b.total_price … chip(b.status) … b.status … b.bundle_id)
  ```
- **Fields (array):** `Bundle` (1.0.3): needs `bundle_id`, `bundle_name`, `items` (array), `bundle_price`, `total_price`, `status`.
- **Screen:** `#/my-bundles`.

#### `myItems`
- **Calls:** `768 │ const d = await api("myItems");` and `886 │ const d = await api("myItems"), free = d.items.filter(i => i.status === "AVAILABLE" && !i.bundle);`
- **Payload:** none.
- **Response read:**
  ```js
  770 │ money(d.total_earned) … d.deals … d.items.filter(i => i.status === "AVAILABLE" || i.status === "BUY_REQUESTED").length
  772 │ i.cover … i.item_id … i.item_name … i.bundle ? i.bundle.bundle_name
  773 │ i.selling_price … chip(i.status) … i.waiting … i.item_id
  774 │ i.status … i.item_id … i.status … i.bundle … i.item_id
  886 │ d.items … i.status … i.bundle
  890 │ i.item_id … i.selling_price … i.cover … i.item_name … i.category_name … i.item_condition
  ```
- **Fields:** `{ items: Item[], total_earned: number, deals: number }`; every item carries `waiting` (number) and `bundle` (`{bundle_id,bundle_name} | null`), plus `cover`, `item_name`, `category_name`, `item_condition`, `selling_price`, `status`, `item_id`.
- **Screens:** `#/my-listings`; `#/bundle/new` (builder uses the same call).

#### `myRentals`
- **Call:** `1029 │ const d = await api("myRentals"), tab = ["owner", "listings"].includes(q.tab) ? q.tab : "renter";` — no payload.
- **Response read:**
  ```js
  1030 │ d.as_renter.filter(b => b.is_late).length
  1033 │ d.as_renter.length … d.as_owner.length … d.my_rentals.length
  1034 │ d.as_renter.map(b => bookingCard(b, "renter"))
  1035 │ d.as_owner.map(b => bookingCard(b, "owner"))
  1036 │ d.my_rentals.map(r => rentalCard(r) … r.rental_item_id)
  ```
  `bookingCard` (`1013-1025`) reads `b.cover`, `b.rental_item_id`, `b.rental_name`, `b.renter_name`, `b.owner_name`, `b.start_date`, `b.end_date`, `b.rental_days`, `b.total_rent`, `b.deposit_amount`, `b.pickup_location`, `b.is_late`, `b.status`, `b.damage_note`, `b.booking_id`, `b.bill_id`.
- **Fields:** `{ as_renter: Booking[], as_owner: Booking[], my_rentals: Rental[] }`.
- **Screen:** `#/my-rentals` (`?tab=renter|owner|listings`).

#### `myRequests`
- **Call:** `811 │ const [mine, inc] = await Promise.all([api("myRequests"), api("incomingRequests")]);` — no payload.
- **Response read (buyer cards, `780-791`):**
  ```js
  781 │ r.request_type … r.offered_price … r.counter_price … r.offered_item_name … r.target.price
  782 │ r.target.cover
  783 │ r.target.kind … r.target.id … r.target.name
  784 │ r.seller.user_id … r.seller.name … r.requested_on … r.status … r.expires_on
  785 │ chip(r.status) … r.request_type
  786 │ r.message
  787 │ r.status … r.counter_price … r.offered_price … r.request_id … r.request_id
  788 │ r.status … r.sold … r.handover_location … r.handover_time … r.agreed_price … r.request_type … r.pass
  789 │ r.sold … r.status … r.bill_id … r.rated
  790 │ r.request_id … r.rated
  791 │ r.status … r.request_id
  812 │ mine.length
  814 │ mine.length
  ```
- **Fields:** buyer-side `Request[]` (1.0.6). `pass` is read only for `ACCEPTED` and `!r.sold`.
- **Screen:** `#/requests` (default `mine` tab).

#### `notifications`
- **Call:** `97 │ if (u) { try { notes = await api("notifications"); } catch (e) { notes = []; } }` — no payload.
- **Response read:**
  ```js
  99 │ notes.filter(n => n.notification_id > seen).length
  102 │ notes.map(n => `<a class="note ${n.notification_id > seen ? "unread" : ""}" href="${esc(n.link)}">${esc(n.text)}<small>${fmt(n.created_on)}</small></a>`)
  120 │ setSeen(Math.max(...notes.map(n => n.notification_id)))
  ```
- **Fields (array):** `notification_id` (comparable number), `link` (hash URL), `text`, `created_on`.
- **Screen:** header bell on every route (`renderHeader`, `92-126`).

#### `profile`
- **Calls:** `145 │ const p = await api("profile"), st = p.student;` (banner strip) and `609 │ const p = await api("profile"), st = p.student;` (profile page).
- **Payload:** none.
- **Response read:**
  ```js
  145 │ p.student … st.verification_status
  146 │ st.verification_status === "PENDING"
  147 │ st.verification_status === "REJECTED" … st.remarks
  610 │ esc(p.email) … chip(st.verification_status)
  613 │ esc(p.first_name)
  614 │ esc(p.last_name)
  615 │ st.semester
  616 │ st.year
  618 │ st.verification_status … st.verification_method … st.name_on_id … st.institute_code … st.branch_code … st.college_id … st.remarks
  620 │ p.phones.map(n => …) … p.phones.length
  ```
- **Fields:** `user_id`, `first_name`, `last_name`, `email`, `role`, `phones: string[]`, `student: Student | null` (the `studentJson` shape, §1.2 `adminVerifications`). `student` may be `null`; the strip guards with `st &&`.
- **Screens:** banner strip on every route for `role === "STUDENT"` (`143-149`); `#/profile`.

#### `rate`
- **Call:** `820 │ api("rate", { request_id: f.dataset.id, ...formData(f) })`
- **Payload:** `request_id`, plus form fields from `form.rate` (`790`): `stars` (`5|4|3|2|1`), `review` (string ≤ 100).
- **Response:** none read; success re-routes.
- **Screen:** `#/requests?tab=mine` for completed deals (`789-790`).

#### `register`
- **Call:** `599 │ const r = await run(() => api("register", data));`
- **Transport:** multipart/form-data (payload contains the `id_card` `File`).
- **Payload keys (built at `578-598`):** `full_name`, `age`, `gender`, `institute_id`, `branch_id`, `college_id`, `year`, `semester`, `email`, `phone_no`, `password`, `id_card` (single `File`), `card_text` (OCR text appended at `597`).
- **Response read:**
  ```js
  601 │ if (r && r.message) {
  602 │ r.verified ? … : … … esc(r.message) … r.problems && r.problems.length … r.problems.map(x => …) … r.name_on_card … r.checked && r.checked.length … r.checked.map(esc) … r.read_text
  ```
- **Fields:** `message` (string), `verified` (bool), `flagged` (bool), `problems: string[]`, `checked: string[]`, `read_text` (string; may be `""`), `name_on_card` (string), `user_id`.
- **Screen:** `#/register`.

#### `removePhone`
- **Call:** `632 │ api("removePhone", { phone_no: b.dataset.rm })`
- **Payload:** `phone_no` (string from `data-rm`).
- **Response:** none read.
- **Screen:** `#/profile`.

#### `removeWish`
- **Calls:** `133 │ api("removeWish", { wish_id: WISHED[key] })` (heart toggle) and `852 │ api("removeWish", { wish_id: b.dataset.rm })` (wishlist row).
- **Payload:** `wish_id` (`WISHED[key]` is the `wish_id` previously read from `wishlist`; the row value is a string).
- **Response:** only truthiness: `133` removes the heart state if truthy; `852` re-routes regardless.
- **Screens:** any card heart; `#/wishlist`.

#### `report`
- **Call:** `405 │ api("report", { item_id: i.item_id, ...formData(rp) })`
- **Payload:** `item_id`, `reason` (`FAKE|INAPPROPRIATE|WRONG_INFO|SPAM|OTHER`), `details` (string ≤ 100, textarea).
- **Response:** truthiness only (form reset on success, `405`).
- **Screen:** `#/item/:id` (report `<details>` block, `400`).

#### `requestRental`
- **Call:** `980 │ api("requestRental", { rental_item_id: r.rental_item_id, start_date: s, end_date: e })`
- **Payload:** `rental_item_id`, `start_date`, `end_date` (`YYYY-MM-DD` strings chosen on the calendar, `930`).
- **Response:** none read; success navigates back to `#/rental/:id`.
- **Screen:** `#/rental/:id`.

#### `resolveReport`
- **Call:** `1097 │ api("resolveReport", { report_id: id, status, action_taken: note, remove_item: rm })`
- **Payload:** `report_id`, `status` (`"RESOLVED"` / `"DISMISSED"`), `action_taken` (string ≤ 80), `remove_item` (**boolean** — `!!b.dataset.rm`, `1098`).
- **Response:** none read.
- **Screen:** `#/admin/reports`.

#### `respondCounter`
- **Calls:** `817 │ api("respondCounter", { request_id: b.dataset.ca, accept: true })`, `818 │ api("respondCounter", { request_id: b.dataset.cd, accept: false })`
- **Payload:** `request_id`, `accept` (**boolean**).
- **Response:** none read.
- **Screen:** `#/requests?tab=mine`, `COUNTERED` requests.

#### `returnRental`
- **Call:** `1038 │ api("returnRental", { booking_id: f.dataset.bk, damage_note: f.elements.damage_note.value })`
- **Payload:** `booking_id`, `damage_note` (string, may be `""`).
- **Response:** truthiness only; success re-routes.
- **Screen:** `#/my-rentals?tab=owner`, `HANDED_OVER` bookings (`1023`).

#### `reviewFlag`
- **Call:** `1114 │ api("reviewFlag", { flag_id: id, action, note })`
- **Payload:** `flag_id`, `action` (`"CLEAR"` / `"BLOCK"`), `note` (string ≤ 100; may be `""` because `promptBox` is not `required`).
- **Response:** none read.
- **Screen:** `#/admin/fraud`.

#### `sellerCard`
- **Call:** `421 │ const s = await api("sellerCard", { user_id: id });`
- **Payload:** `user_id` (string from `#/seller/:id`).
- **Response read:**
  ```js
  423 │ esc(s.name) … esc(s.institute || "") … esc(s.branch || "") … esc(s.semester || "-") … fmtD(s.member_since) … s.verification_status === "VERIFIED"
  425 │ s.avg_rating != null … s.avg_rating … s.rating_count
  426 │ s.sales_count
  427 │ s.reply_hours != null … s.reply_hours
  428 │ s.reviews.map(r => … r.stars … r.rated_on … r.review … r.buyer_name … r.item_name)
  429 │ s.items.map(itemCard)
  ```
- **Fields:** `TrustCard` (1.0.2) plus `reviews: [{ stars, review, rated_on, buyer_name, item_name }]` and `items: Item[]`. UI reads `name`, `institute`, `branch`, `semester`, `member_since`, `verification_status`, `avg_rating`, `rating_count`, `sales_count`, `reply_hours`, `reviews`, `items`. `user_id` is returned but only used implicitly through the card links in `sellerBlock`.
- **Screen:** `#/seller/:id`.

#### `semesterKit`
- **Call:** `832 │ const k = await api("semesterKit");` — no payload.
- **Response read:**
  ```js
  833 │ k.semester … k.branch
  834 │ k.covered … k.total
  835 │ k.cheapest_total
  836 │ k.bundles.length … k.bundles.map(bundleCard)
  837 │ k.subjects.map(s => … s.subject_name … s.subject_code … s.items.length … s.cheapest … s.via_bundle)
  838 │ s.items.map(i => … i.item_id … i.item_name … i.item_condition … i.selling_price) … s.via_bundle … s.subject_id
  ```
- **Fields:** `semester`, `branch` (branch code), `covered`, `total`, `cheapest_total`, `bundles: Bundle[]`, `subjects: [{ subject_id, subject_name, subject_code, items: Item[], via_bundle, covered, cheapest }]`, `all_branch_id` (returned, unread).
- **Screen:** `#/kit`.

#### `sendRequest`
Two call sites.
- **Item request:** `416 │ api("sendRequest", { item_id: i.item_id, request_type: type, ...f })`
  - Payload keys: `item_id`, `request_type` (`"BUY"` / `"OFFER"` / `"SWAP"`), plus form fields drawn at `410-412`: `offered_price` (OFFER only), `offered_item_id` (SWAP only), `message` (optional, ≤ 100).
- **Bundle request:** `927 │ api("sendRequest", { bundle_id: b.bundle_id, request_type: "BUY", message: f.message.value })`
  - Payload keys: `bundle_id`, `request_type` (`"BUY"`), `message`.
- **Response:** none read (truthy → navigate back to the item/bundle).
- **Screens:** `#/item/:id` (request form `#req`), `#/bundle/:id` (form `#bq`).

#### `setActive`
- **Call:** `1107 │ api("setActive", { user_id: b.dataset.u, is_active: b.dataset.to })`
- **Payload:** `user_id`, `is_active` — a **string** `"0"` or `"1"` (from `data-to="${u.is_active ? 0 : 1}"`, `1105`). Backend parses it with `T.truth`, which accepts `"1"` and treats `"0"` as false.
- **Response:** none read; success re-routes.
- **Screen:** `#/admin/users`.

#### `setSettings`
- **Call:** `1136 │ api("setSettings", { farewell_banner: e.target.checked ? 1 : 0 })`
- **Payload:** `farewell_banner` — a **number** `1` or `0` (backend `T.truth(1)` / `T.truth(0)`).
- **Response:** none read; the admin view calls `renderStrips()` which re-fetches `settings` (`1136`).
- **Screen:** `#/admin/settings`.

#### `settings`
- **Calls:** `141 │ SETTINGS = await api("settings");` and `1133 │ const s = await api("settings");` — no payload.
- **Response read:**
  ```js
  142 │ if (SETTINGS.farewell_banner) …
  1135 │ ${s.farewell_banner ? "checked" : ""}
  ```
- **Fields:** `farewell_banner` (boolean/truthy).
- **Screens:** every route (`renderStrips`, `139-151`); `#/admin/settings`.

#### `updateItem`
- **Call:** `722 │ api("updateItem", { item_id: i.item_id, ...formData(f) })`
- **Payload keys (from `#ef`):** `item_id`, `item_name`, `description`, `selling_price`, `item_condition`, `pickup_location`. `original_price` is a **disabled** input (`715`), so it is not submitted.
- **Response:** none read; success navigates to `#/item/:id`.
- **Screen:** `#/sell/:id`.

#### `updateProfile`
- **Call:** `630 │ api("updateProfile", formData(f))`
- **Payload (from `#pf`):** `first_name`, `last_name`, `semester`. (`year` is a disabled display input, `616`.)
- **Response:** none read; success re-routes.
- **Screen:** `#/profile`.

#### `verifyStudent`
- **Call:** `1086 │ api("verifyStudent", { user_id: id, status, remarks })`
- **Payload:** `user_id`, `status` (`"VERIFIED"` / `"REJECTED"`), `remarks` (string from `promptBox`; required for reject/revoke, may be `""` for approve).
- **Response:** none read; success re-routes.
- **Screen:** `#/admin/verifications`.

#### `withdrawBundle`
- **Call:** `912 │ api("withdrawBundle", { bundle_id: b.dataset.wd })`
- **Payload:** `bundle_id` (string from `data-wd`).
- **Response:** none read; success re-routes.
- **Screen:** `#/my-bundles`.

#### `withdrawItem`
- **Calls:** `404 │ api("withdrawItem", { item_id: i.item_id })` and `775 │ api("withdrawItem", { item_id: b.dataset.wd })`
- **Payload:** `item_id` (string).
- **Response:** truthiness only; on success the detail page navigates to `#/my-listings` (`404`) and the list re-routes (`775`).
- **Screens:** `#/item/:id` (owner action box), `#/my-listings`.

#### `withdrawRental`
- **Call:** `1039 │ api("withdrawRental", { rental_item_id: b.dataset.wr })`
- **Payload:** `rental_item_id` (string from `data-wr`).
- **Response:** none read; success re-routes.
- **Screen:** `#/my-rentals?tab=listings`.

#### `wishlist`
- **Calls:** `98 │ (await api("wishlist")).forEach(...)`, `135 │ const list = await api("wishlist").catch(() => [])`, `842 │ const ws = await api("wishlist"), pre = parseHash().q.subject || "";`
- **Payload:** none.
- **Response read:**
  ```js
  98 │ (await api("wishlist")).forEach(w => { if (w.keyword) WISHED[wishKey(w.keyword)] = w.wish_id; })
  135 │ list.find(x => wishKey(x.keyword) === key) … w.wish_id
  849 │ w.keyword … w.subject_name … w.category_name … w.max_price … w.wish_id
  850 │ w.matches.length … w.matches.map(m => … m.is_new … itemCard(m))
  ```
- **Fields (array):** `wish_id`, `student_id`, `subject_id`, `category_id`, `keyword`, `max_price`, `created_on`, `is_active`, `category_name`, `subject_name`, `matches: (Item & { is_new: boolean })[]`. UI reads `wish_id`, `keyword`, `subject_name`, `category_name`, `max_price`, `matches`, `m.is_new`.
- **Screens:** header (builds `WISHED` map, `96-98`), card hearts (`135`), `#/wishlist`.

---

## 2. Session object

The “session object” is whatever `api("login")` returns, written verbatim to `localStorage["ck_session"]` with an added `expires` field (`api.js:9-10, 75-86`), then read synchronously by `session()` (`api.js:23-35`) and exposed to the renderer as `me()` (`app.js:20`).

Returned by the backend (`backend/api/auth.js:38-46`, `sessionJson`):

```js
{
  user_id,
  name,
  role,                 // "STUDENT" | "ADMIN"
  verification_status,  // may be null when there is no student row
  remarks
}
```

The client adds:

```js
expires   // Date.now() + 8 * 60 * 60 * 1000
```

Fields `app.js` actually reads:

| Field | Read at (line: expression) | Purpose |
| --- | --- | --- |
| `user_id` | `84: "ck_seen_" + (u ? u.user_id : 0)`; `373: u.user_id === i.seller_id`; `710: me().user_id !== i.seller_id`; `916: u.user_id === b.seller_id`; `958: u.user_id === r.owner_id` | localStorage key, ownership checks |
| `role` | `98: u.role === "STUDENT"`; `100: u.role === "STUDENT" … u.role === "ADMIN"`; `104: isStudent`; `107: isAdmin`; `131: u.role !== "STUDENT"`; `143: u.role === "STUDENT"`; `176: u.role === "STUDENT"`; `233: u.role !== role` (`need`); `287: u.role === "ADMIN"`; `308, 316, 326, 378, 916, 958: u.role === "STUDENT" / "ADMIN"`; `499: r.role === "ADMIN"` (login response) | navigation, menu, permission gates |
| `name` | `103: u.name.split(" ")[0]`; `289: u.name.split(" ")[0]` | header greeting, home greeting |

Fields returned but **never read** by `app.js`: `verification_status`, `remarks`, `expires` (used only by `session()` itself). There is no `email`, `first_name` or `last_name` on the session object — those come from `profile`.

Client-side semantics that the Next.js handler must preserve:

1. `login` must return a JSON **object** (not a wrapper such as `{ user: … }`), because the whole body becomes the session.
2. `logout` and `deleteAccount` are the only operation names that clear the stored session (`api.js:87`); any `401` also clears it (`api.js:67-70`).
3. A stale `expires` causes `session()` to return `null` and set `ck_expired=1`, which `viewLogin` renders as “Your session expired.” (`api.js:27-30`, `app.js:488-489`).
4. `session()` returning `null` is the only “logged out” signal; there is no `/me` call.

---

## 3. `meta` and `settings`

### 3.1 `META` (from `api("meta")`, cached at `app.js:230`)

| `META` member | Properties read | Read at (line) | Used for |
| --- | --- | --- | --- |
| `categories` | `category_id` | `171, 341, 740, 847` | category tiles, filter list, sell category select, wishlist category select |
| `categories` | `category_name` | `171, 341, 740, 847` | labels |
| `categories` | `is_academic` | `740` | sell form filters categories by item kind (`true` for ACADEMIC, `false` for GENERAL) |
| `categories` | `is_rentable` | `315, 984` | rent browse filter and rent listing form |
| `branches` | `branch_id` | `333, 562, 743` | option values in browse filter, register, sell |
| `branches` | `branch_name` | `562, 743` | register + sell labels |
| `branches` | `branch_code` | `333, 562` (`b.branch_code !== "ALL"`), `333` (option value) | browse filter excludes the synthetic `ALL` branch |
| `subjects` | `subject_id` | `335, 742, 846` | option values |
| `subjects` | `subject_name` | `335, 742, 846` | labels |
| `institutes` | `institute_id` | `561` | register college select value |
| `institutes` | `institute_name` | `561` | register college label |
| `locations` | *(array of strings)* | `338, 707, 799, 991` | pickup-place / handover-place selects (`opts(..., "v", "l", ...)` over `{v,l}` wrappers) |
| `settings` | *(not read)* | — | ignored; the UI calls `api("settings")` instead (`141`) |

Returned by `auth.js:17-36` but unread by `app.js`: `subjects[].subject_code`, `institutes[].institute_code`, `categories[].parent_category_id`, `meta.settings`.

Required invariants:

- `META.branches` must contain a row whose `branch_code === "ALL"` (it is filtered out everywhere except the sell/register selects; `allBranchId()` in `views.js:253-256` depends on it server-side too).
- `META.locations` must be an array of plain strings.
- Every `category_id` / `branch_id` / `subject_id` / `institute_id` must be usable as an `option` value and later accepted by the corresponding handler.
- `META` is fetched **once per page load** and never refreshed (`230`); switching routes does not re-fetch.

### 3.2 `SETTINGS` (from `api("settings")`)

| Field | Read at (line) | Purpose |
| --- | --- | --- |
| `farewell_banner` | `142: if (SETTINGS.farewell_banner)`; `1135: ${s.farewell_banner ? "checked" : ""}` | shows the farewell-sale strip on every route; drives the admin checkbox |

- `SETTINGS` is initialised to `{}` (`8`) and replaced on every route by `renderStrips()` (`141`); a failed call also resets it to `{}`, hiding the banner.
- `settings` is also fetched independently by `#/admin/settings` (`1133`) and re-fetched after `setSettings` (`1136`).
- The backend stores this as the single row `site_setting { Set_Key: "CLEAROUT_MODE" }` and returns `{ farewell_banner: boolean }` (`backend/api/auth.js:12-15`, `views.js:845-848`).

---

## 4. Routes

`parseHash()` splits `location.hash` on `?` (`app.js:77-81`); route names are the non-empty `/`-separated segments. Dispatch is `app.js:238-258`.

Every route first runs:

```js
230 │ if (!META) META = await api("meta");
231 │ await Promise.all([renderHeader(), renderStrips()]);
```

so **every** route depends on `meta`, `settings`, and (when logged in) `notifications`; for students it also depends on `wishlist` (header) and `profile` (banner strip) — `app.js:94-98, 139-149`.

| Hash route | Query keys read | View function | `api()` calls the screen depends on |
| --- | --- | --- | --- |
| `#/` | — | `viewHome` (`266`) | `home` (`267`) |
| `#/browse` (items) | `q`, `kind`, `branch_id`, `semester`, `subject_id`, `condition`, `min_price`, `max_price`, `pickup`, `sort`, `category_id`, `page` | `viewBrowse` (`303`) | `listItems` (`326`) |
| `#/browse?tab=bundles` | `tab=bundles`, `q`, `page` | `viewBrowse` | `listBundles` (`307`) |
| `#/browse?tab=rent` | `tab=rent`, `q`, `category_id`, `max_rate`, `sort`, `page` | `viewBrowse` | `listRentals` (`315`) |
| `#/item/:id` | `:id` = `item_id` | `viewItem` (`372`) | `getItem` (`373`); actions: `sendRequest` (`416`), `report` (`405`), `withdrawItem` (`404`), `addWish`/`removeWish` (delegated, `127-136`) |
| `#/seller/:id` | `:id` = `user_id` | `viewSeller` (`420`) | `sellerCard` (`421`) |
| `#/login` | — | `viewLogin` (`487`) | `login` (`498`) |
| `#/register` | — | `viewRegister` (`551`) | `register` (`599`) |
| `#/bundle/new` | — (requires `STUDENT`, `244`) | `viewBundleBuilder` (`885`) | `myItems` (`886`), `createBundle` (`903`) |
| `#/bundle/:id` | `:id` = `bundle_id` | `viewBundle` (`915`) | `getBundle` (`916`), `sendRequest` (`927`) |
| `#/rental/:id` | `:id` = `rental_item_id` | `viewRental` (`957`) | `getRental` (`958`), `requestRental` (`980`) |
| `#/bill/:id` | `:id` = `bill_id` (requires login, `246`) | `viewBill` (`867`) | `bill` (`868`) |
| `#/sell` | — (requires `STUDENT`, `247`) | `viewSell` (`706`) | `fairPrice` (`694` via `fairPanel`), `createItem` (`762`) |
| `#/sell/:id` | `:id` = `item_id` | `viewSell` (edit branch, `708`) | `getItem` (`709`), `fairPrice` (`694` via `720`), `updateItem` (`722`) |
| `#/rent/new` | — (requires `STUDENT`, `248`) | `viewRentalForm` (`983`) | `createRental` (`1003`) |
| `#/my-listings` | — (requires `STUDENT`) | `viewMyListings` (`767`) | `myItems` (`768`), `withdrawItem` (`775`) |
| `#/my-bundles` | — (requires `STUDENT`) | `viewMyBundles` (`908`) | `myBundles` (`909`), `withdrawBundle` (`912`) |
| `#/my-rentals` | `tab` = `renter` (default) \| `owner` \| `listings` | `viewMyRentals` (`1028`) | `myRentals` (`1029`); `decideRental`/`handoverRental`/`cancelBooking` (`1037`), `returnRental` (`1038`), `withdrawRental` (`1039`) |
| `#/requests` | `tab` = `mine` (default) \| `inbox` | `viewRequests` (`810`) | `myRequests` + `incomingRequests` (`811`), `respondCounter` (`817-818`), `cancelRequest` (`819`), `rate` (`820`), `decideRequest` (`824`), `markSold` (`827`) |
| `#/kit` | — (requires `STUDENT`) | `viewKit` (`831`) | `semesterKit` (`832`) |
| `#/wishlist` | `subject` (preselects the subject `<select>`, `842, 846`) | `viewWishlist` (`841`) | `wishlist` (`842`), `addWish` (`851`), `removeWish` (`852`) |
| `#/clearout` | — (requires `STUDENT`) | `viewClearout` (`855`) | `clearoutPreview` (`856`), `clearoutApply` (`863`) |
| `#/profile` | — (requires `STUDENT`) | `viewProfile` (`608`) | `profile` (`609`), `updateProfile` (`630`), `addPhone` (`631`), `removePhone` (`632`), `changePassword` (`633`), `accountImpact` (`648`), `deleteAccount` (`673`) |
| `#/admin` | — (requires `ADMIN`, `257`; section defaults to `dashboard`) | `viewAdmin` → `adminDashboard` (`1066`) | `adminOverview` (`1067`) |
| `#/admin/dashboard` | — | `adminDashboard` | `adminOverview` (`1067`) |
| `#/admin/verifications` | — | `adminVerifications` (`1079`) | `adminVerifications` (`1080`), `verifyStudent` (`1086`) |
| `#/admin/reports` | `all=1` (show closed too, `1093`) | `adminReports` (`1092`) | `adminReports` (`1093`), `resolveReport` (`1097`) |
| `#/admin/users` | `q` (search, `1103`) | `adminUsers` (`1102`) | `adminUsers` (`1103`), `setActive` (`1107`) |
| `#/admin/fraud` | — | `adminFraud` (`1110`) | `fraudFlags` (`1111`), `reviewFlag` (`1114`) |
| `#/admin/oversight` | — | `adminOversight` (`1119`) | `adminOversight` (`1120`), `adminRemoveRental` (`1123`), `adminRemoveBundle` (`1124`) |
| `#/admin/activity` | — | `adminActivity` (`1127`) | `activityLog` (`1128`) |
| `#/admin/settings` | — | `adminSettings` (`1132`) | `settings` (`1133`), `setSettings` (`1136`) |
| any other | — | fallback empty box (`258`) | none |

Admin navigation (sidebar) is `ADMIN_TABS` at `1054`: `dashboard`, `verifications`, `reports`, `users`, `fraud`, `oversight`, `activity`, `settings`. Unknown sections fall back to `dashboard` (`1058`).

Hash links generated by the shell (not exhaustive but all resolvable): `#/`, `#/browse`, `#/browse?tab=bundles`, `#/browse?tab=rent`, `#/browse?sort=price_asc`, `#/browse?category_id=<id>`, `#/item/<id>`, `#/seller/<id>`, `#/bundle/<id>`, `#/bundle/new`, `#/rental/<id>`, `#/rent/new`, `#/bill/<id>`, `#/sell`, `#/sell/<id>`, `#/requests`, `#/requests?tab=inbox`, `#/my-listings`, `#/my-bundles`, `#/my-rentals`, `#/my-rentals?tab=owner`, `#/my-rentals?tab=listings`, `#/kit`, `#/wishlist`, `#/wishlist?subject=<id>`, `#/clearout`, `#/profile`, `#/login`, `#/register`, `#/admin/<section>`, `#/admin/reports?all=1`, `#/admin/users?q=<text>`.

Guards (`need`, `app.js:233`): missing session → `#/login`; wrong role → `#/`. `session expired` errors anywhere also redirect to `#/login` (`65, 260`).

---

## 5. Gaps

### 5.1 Operation coverage

Every operation name invoked by `app.js` is registered by an Express module:

- `auth`: `meta`, `settings`, `login`, `register`, `logout`, `profile`, `updateProfile`, `addPhone`, `removePhone`, `changePassword` (`auth.js:275`).
- `catalog`: `home`, `listItems`, `getItem`, `fairPrice`, `myItems`, `createItem`, `updateItem`, `withdrawItem`, `sellerCard`, `semesterKit`, `clearoutPreview`, `clearoutApply`, `report`, `notifications`, `wishlist`, `addWish`, `removeWish`, `rate` (`catalog.js:641-645`).
- `requests`: `sendRequest`, `myRequests`, `incomingRequests`, `decideRequest`, `respondCounter`, `cancelRequest`, `markSold`, `bill` (`requests.js:410`).
- `bundles`: `listBundles`, `getBundle`, `createBundle`, `myBundles`, `withdrawBundle` (`bundles.js:112`).
- `rentals`: `listRentals`, `getRental`, `createRental`, `withdrawRental`, `requestRental`, `myRentals`, `decideRental`, `cancelBooking`, `handoverRental`, `returnRental` (`rentals.js:268-271`).
- `admin`: `adminOverview`, `adminUsers`, `adminVerifications`, `verifyStudent`, `adminReports`, `resolveReport`, `setActive`, `setSettings`, `fraudFlags`, `reviewFlag`, `activityLog`, `adminOversight`, `adminRemoveRental`, `adminRemoveBundle` (`admin.js:353-357`).
- `account`: `accountImpact`, `deleteAccount` (`account.js:250`).

**There is no `api()` call in `app.js` without a backend handler.** (`decideRental`, `handoverRental`, `cancelBooking` arrive through a computed name at `1037`, but all three exist.)

### 5.2 Fields read by `app.js` that no handler returns

No field is missing on an unconditional path. The following are the only reads whose backing field is absent or `null` in some response — all are guarded, but each becomes a rendering bug if a Next.js handler drops the field entirely instead of emitting `null`/`""`:

| Read | Where | Backend reality | Consequence |
| --- | --- | --- | --- |
| `i.age_in_months` on an **ACADEMIC** item (edit form) | `app.js:720` (`() => i.age_in_months || 0`) | `itemToJson` emits `age_in_months` only for `GENERAL` (`views.js:180-190`) | Falls back to `0`; `fairPrice` preview slightly optimistic. Benign but should be sent as `0` for academic items. |
| `i.fair` | `app.js:349-355` (`fairBar`) | Present only on `itemJson` (detail/wishlist/myItems/bundle items), not on the bare `itemToJson` (`views.js:384`) | `fairBar` returns `""` when absent (`350`). Never used on `listItems` cards. |
| `i.bundle` | `app.js:186, 374, 380, 772, 886` | `null` unless the item's bundle status is `AVAILABLE`/`REQUESTED` (`views.js:388-392`) | “In a bundle” badges disappear for items in `SOLD`/`REMOVED` bundles; the detail CTA also disappears. Intended behaviour. |
| `mine.pass` / `mine.handover_location` / `mine.handover_time` | `app.js:385, 788, 925` | `pass` is `null` unless `status === "ACCEPTED" && !sold` (`views.js:661`); `getBundle` re-nulls it (`bundles.js:44`) | Guarded by `mine.status === "ACCEPTED" && mine.pass`. |
| Seller-side `Request.offered_item` | `app.js:795` | `null` unless `Swap_I_ID` is set (`views.js:643-655`) | Dereferenced only for `request_type === "SWAP"`. |
| Buyer-side `Request.seller`, `.offered_item_name`, `.pass`, `.rated` | `app.js:784, 781, 788, 790` | Emitted only when `sellerSide === false` (`views.js:656-664`) | Absent in `incomingRequests`; seller cards never read them. |
| Seller-side `Request.buyer_name`, `.buyer_semester`, `.offered_item` | `app.js:795, 806` | Emitted only when `sellerSide === true` (`views.js:639-655`) | Absent in `myRequests`; buyer cards never read them. |
| `bill.discount_percent` on a **RENTAL** bill | `app.js:869, 875` | Not set on the rental branch of `bill` (`requests.js:386-407`) | Guarded by `sale && b.discount_percent`. |
| `bill.damage_note` on a **SALE** bill | `app.js:879` | Set only for rentals (`requests.js:406`) | Guarded by truthiness. |
| `bill.deposit_amount` on a **SALE** bill | `app.js:878` | `null` when `Bill_Deposit` is null (`requests.js:337`) | Guarded by `!= null`. |
| `bill.swapped_for` on a **RENTAL** bill | `app.js:876` | Set only for sale bills (`requests.js:380-382`) | Guarded by truthiness. |
| `profile.student` for an **ADMIN** | `app.js:145, 609` | `null` (no `student` row) (`auth.js:220`) | `viewProfile` is student-only (`256`); strip guards `st &&`. |
| `session.verification_status` / `session.remarks` | never read | May be `null` for an admin / missing student row (`auth.js:65-66`) | No impact; keep them for compatibility but they are not required by `app.js`. |
| `st.year`, `st.name_on_id`, `st.institute_code`, `st.branch_code`, `st.college_id`, `st.verification_method`, `st.remarks`, `st.semester` | `app.js:615-618` | All present in `studentJson` (`views.js:90-115`) | — |
| `d.total_earned`, `d.deals` | `app.js:770` | Present in `myItems` (`catalog.js:184`) | — |
| `h.kit`, `h.wishes`, `h.picked` | `app.js:288-295` | Present only when a viewer is resolved (`catalog.js:50-65`) | Home reached only for students (`287`). |

True **shape** requirements that are easy to break in a port:

1. `notification_id` must be **numeric** and monotonically comparable — the UI computes unread as `notification_id > seen` and stores `Math.max(...)` in localStorage (`app.js:85-86, 99, 102, 120`). A UUID/string breaks the badge.
2. `my_request` must be `null` (not omitted/`{}`) when there is no request — the UI tests truthiness (`app.js:374, 383, 916, 925`).
3. `images` and `booked` must always be arrays (`app.js:367, 388, 961, 973`); `lines`, `reviews`, `items`, `matches`, `bundle.items`, `damage_notes` likewise. `bundleCard` calls `b.items.length` unconditionally (`194`).
4. `seller`, `owner` and `b.seller` must be objects on list cards (`metaRow`, `sellerBlock`), not `null`.
5. `stats.items`, `stats.bundles`, `stats.rentals`, `kit.covered`, `kit.total`, `wishes.count`, `wishes.new_matches` must be numbers (they are interpolated directly, `275-295`).
6. `ok`-style mutation responses must never be `null`: several call sites gate navigation on the return value (`r && r.item_id`, `r && r.bundle_id`, `r && r.rental_item_id`, `r && r.bill_id`) and `run()` returns `false` for `undefined`… `run()` actually returns `true` for `undefined` (`65`), so `{ok:true}` and `undefined` both work — but returning `null` would suppress the success toast/navigation where `r` is tested.

### 5.3 Payload / validation mismatches

| Issue | UI | Backend |
| --- | --- | --- |
| Year 5 is selectable | `app.js:552` offers years `1..5`; `576` derives semesters `2y-1` and `2y` (up to 10) | `auth.js:111-116` rejects `year < 1 || year > 4` and any semester outside `{2y-1, 2y}`; semester is further limited to 1–8 elsewhere |
| `register` `year=5` / `semester=9,10` | Can be submitted | Always rejected with “Year must be 1 to 4.” / “Semester … does not belong …” |
| `createItem` has no `item_kind` key | Kind is implied by the selected category (`app.js:739-749`) | `catalog.js:231` derives academic/general from `category.Cat_IsAcademic` — correct as long as `META.categories[].is_academic` matches that column |
| `handoverRental` / `cancelBooking` send `decision: undefined` | `app.js:1037` always includes `decision` | Dropped by `JSON.stringify`; ignored by the handlers |
| `decideRequest` always sends `handover_location`, `handover_time`, `counter_price` (possibly `""`) | `app.js:824` spreads `formData(f)` | Only `ACCEPT` reads the handover fields; only `COUNTER` reads `counter_price` |
| `setActive.is_active` is a string `"0"`/`"1"` | `app.js:1105, 1107` via `data-to` | `admin.js:205` uses `T.truth`, which accepts `"1"` and rejects `"0"` |
| `setSettings.farewell_banner` is a number `1`/`0` | `app.js:1136` | `admin.js:212` `T.truth` accepts `1` and rejects `0` |
| `resolveReport.remove_item` is a boolean | `app.js:1097-1099` | `admin.js:180` `T.truth` accepts booleans |
| `respondCounter.accept` is a boolean | `app.js:817-818` | `requests.js:230` `T.truth` accepts booleans |
| `clearoutApply.item_ids` / `createBundle.item_ids` are JSON arrays | `app.js:863, 903` | `request.stringList` handles both a JSON array and repeated form values (`req.js:35-44`); a Next.js handler must too |
| `addWish` from a heart omits `subject_id`/`category_id` | `app.js:134` | `catalog.js:581-593` maps `""`/missing to `null` |
| `addWish.max_price` from a heart is a string | `app.js:134` (`h.dataset.price`) | `request.i` parses it (`req.js:33`) |
| `deleteAccount` sends only `password` | `app.js:673` | The typed `DELETE` confirmation is client-side only |
| `login` body also carries `card_text` for register | `app.js:597` | `auth.js:132` uses it for OCR matching; empty text ⇒ `PENDING` |
| Multipart fields `photos`/`cover` | `app.js:762, 1003` | `server.js:113` limits `photos` to 5 files and `server.js:51-55` limits size to 10 MB at multer level (3 MB in UI, `455`) |
| `createItem`/`createRental` require 3–5 photos | `app.js:759, 1001` | `catalog.js:230`, `rentals.js:82` reject fewer than 3 |
| `updateItem` cannot change `original_price` | disabled input, `app.js:715` | `catalog.js:306-333` never reads `original_price` |

### 5.4 Behavioural notes for the Next.js port

1. `meta` and `settings` are separate operations even though `meta.settings` exists; keep both, because `app.js:141` calls `settings` on every route while `meta` is cached.
2. `home` is public (settles `stats`/`just_listed` without a session) but adds `kit`, `wishes`, `picked` for a student; `picked` items **must** carry a non-null `relevance` with a `why` array (`app.js:298`).
3. `notifications` is called with no arguments on every route and must not 401 the page: `renderHeader` swallows errors (`97`), but a 401 would also clear the client session (`api.js:67-70`).
4. `wishlist` is called for students on every route (`98`); it must be cheap enough for a page load.
5. `bill` must authorise buyer/owner/admin, and must set `kind` (`"SALE"` vs `"RENTAL"`) because every label on the page branches on it (`869-881`).
6. `markSold` and `returnRental` return the new `bill_id`, which the UI immediately opens (`828`, `1038` followed by `route()`).
7. `fairPrice` is a pure calculation; it is called on every keystroke of the sell form (`694-702`). Keep it side-effect free and cheap.
8. `clearoutPreview` and `clearoutApply` are a preview/apply pair; `clearoutApply` ignores rows that are no longer eligible and returns `{ updated }`, which the UI ignores.
9. The `#/item/:id` page calls `getItem` twice on the edit route (`373` detail, `709` edit) — the response must include both `fair`/`images`/`log`/`swap_choices` and the edit-form fields.
10. `sellerCard` aggregates reviews across sold items **and** sold bundles; the UI expects `reviews` and `items` to always be arrays, even for a brand-new seller.
11. `adminVerifications` entries combine `studentJson` with `users.U_Email`; `name` and `email` are overwritten after `studentJson`, so both must be present.
12. `adminReports` returns all reports (open and closed); filtering for `OPEN` happens client-side unless `?all=1` (`1093`).
13. `adminOversight` rentals are `rentalJson` + `owner_name` + `damage_notes`; bundles are `bundleJson` + `seller_name`. `seller_name`/`owner_name` are **not** part of the base shapes and will be missing if the port reuses them verbatim (`admin.js:305-331`).
14. `retail`-style hard-coded UI values (40% bundle discount at `275, 891`, 3-day request expiry text at `399, 813`) are not API-driven; keep them if the UI must stay unchanged.
15. `session()` is synchronous and localStorage-backed; a Next.js server route cannot validate it per request except through the `ck_session` cookie, so `login` must keep setting that cookie (HttpOnly, 8 h) in addition to returning the body.

---

*End of contract.*

