# Copper & Bean Café

A MERN café website with mobile dine-in ordering, table visits, printable QR codes, a kitchen queue, and staff management. The café name, hours, location, and menu are sample data.

## Run on Windows with VS Code

1. Extract the ZIP. In VS Code, open the `cafe-table-manager` folder and choose **Terminal → New Terminal**.
2. Install Node.js 24 LTS and start Docker Desktop. Run these commands in the VS Code PowerShell terminal.

   ```powershell
   npm ci
   Copy-Item .env.example .env
   docker compose up -d
   ```

3. Open `.env`. Set `BOOTSTRAP_EMAIL` and a unique password of at least 12 characters for `BOOTSTRAP_PASSWORD`. If you use MongoDB Atlas, set `MONGODB_URI` to your cluster connection string and skip the Docker commands. The database account needs permission to create indexes and write to the configured database.
4. If using Docker, wait for the container to start, then initialize the local MongoDB replica set once.

   ```powershell
   docker compose exec mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
   ```

5. Run the seed and start the API.

   ```powershell
   npm run seed
   npm start
   ```

6. Open a second terminal and start React.

   ```powershell
   npm run dev
   ```

7. Open [the café menu](http://localhost:5173/) and [the staff dashboard](http://localhost:5173/staff). Sign in with the manager credentials you set in `.env`. Seeding again preserves existing records and existing manager passwords.

For a local build served directly by Express, run `npm run build`, set `PUBLIC_ORIGIN=http://localhost:3000` in `.env`, and restart `npm start`. Use port 3000 in your browser.

## Try the QR flow

1. In the staff dashboard, select **Tables → T-01 → Open table → Show QR**. Copy the link or print the QR card.
2. Open the link in a separate browser profile or private window. Browse the menu and open the cart. Ordering requires device approval.
3. Select **Join table** and show the eight-digit code to staff at the table. Staff enter the code on the selected table's dashboard. Each code expires after three minutes.
4. On the guest screen, select **Enable ordering** after approval. Add menu items, open the cart, and place an order. Watch the status change from the staff dashboard or kitchen queue.
5. Open the original QR link in a third browser profile. It can still browse the menu while T-01 is occupied. The copied link grants zero ordering permissions.
6. Select **Close table**. Guest access ends immediately and orders awaiting approval are cancelled. Select **Mark clean**, then **Open table** for the next group.

A table can have several approved browsers. Staff can revoke each device from the table dashboard. Dining access expires after six hours if staff forget to close the table. Close an expired visit before reopening the table. Enable **Settings → Require staff approval for each new order** to hold new orders outside the kitchen queue until staff approve them.

## Run the tests

With the replica set running and `.env` configured:

```powershell
npm test
npm run build
```

The integration suite creates its own randomly named database and deletes it on completion. Set `TEST_MONGODB_URI` to use a separate test cluster. The test account needs permission to create and drop that temporary database. The suite covers copied QR access, pairing expiry and replay, browser and table isolation, price validation, concurrent retries, cross-origin requests, kitchen approval, device revocation, and table turnover.

## Deploy for real phone scans

- Run `npm run build`. Serve the frontend and API from Express behind an HTTPS reverse proxy on the same origin. Set `NODE_ENV=production` and set `PUBLIC_ORIGIN` to the exact HTTPS origin with no trailing slash. Print QR cards after configuring it. A QR pointing to localhost works only on the computer running the app.
- Express binds to `127.0.0.1` by default. Set `BIND_HOST` if required by your hosting setup. When one trusted reverse proxy terminates TLS, set `TRUST_PROXY_HOPS=1`, keep the app port private, and have the proxy overwrite incoming forwarded headers.
- Use an authenticated MongoDB replica set or Atlas cluster for deployment. Docker Compose is for local development. Keep `.env` out of git and remove the bootstrap password from the server environment after seeding.
- Update sample café details in `client/main.jsx`. Manage menu items, table IDs, and staff access through the dashboard.

## Implementation

- Express validates API inputs with Zod and enforces staff roles. Staff passwords are hashed with Argon2id. MongoDB stores digests of session tokens. Production cookies use Secure, HttpOnly, SameSite=Strict, and the `__Host-` prefix.
- The permanent QR contains the table ID. A short-lived pairing approval belongs to a specific browser and table visit. Expiry is enforced at request time. MongoDB transactions serialize table closure with pairing, revocation, and order submission.
- The server calculates totals with menu prices in integer paise. An idempotency key protects each order against duplicate submission. Existing orders preserve their recorded prices after menu edits.
- MongoDB collections and indexes are in `server/db.js`. Core routes are in `server/app.js`, sample data in `server/seed.js`, and integration tests in `test/security.test.js`.

Café interior photograph from [Unsplash](https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb).
