# Role switching API (Flutter integration)

This backend supports one account operating in shopper and shopkeeper modes.
The active mode is returned as `user.role`:

- `shopper`: shopper endpoints and shopper purchase flows are available.
- `shopkeeper`: shopkeeper sales/dashboard flows are available.
- `admin` and `staff` are privileged account roles and cannot be changed through
  the role-switch endpoint.

Switching mode does not create another account, delete a shop, clear business
details, change wallet balances, or reset tokens/purchase history. The backend
uses the persisted active role to authorize requests.

## Get available modes

Call this after login/verification and when restoring app state:

```http
GET /api/auth/me
Authorization: Bearer <accessToken>
```

The response includes the active user and `availableRoles`:

```json
{
  "statusCode": 200,
  "data": {
    "user": {
      "_id": "665...",
      "name": "Jane Doe",
      "email": "jane@example.com",
      "role": "shopper",
      "businessType": "shop"
    },
    "availableRoles": ["shopper", "shopkeeper"]
  },
  "message": "Profile fetched successfully",
  "success": true
}
```

Use `availableRoles` to decide whether to show the switch option. A shopper
without shopkeeper eligibility receives `["shopper"]`. Eligibility is retained
for shopkeeper signups and accounts that have registered shops/business data.

## Switch mode

```http
POST /api/auth/switch-role
Authorization: Bearer <accessToken>
Content-Type: application/json

{ "role": "shopkeeper" }
```

To switch back, send:

```json
{ "role": "shopper" }
```

Success response (`200`):

```json
{
  "statusCode": 200,
  "data": {
    "user": {
      "_id": "665...",
      "name": "Jane Doe",
      "email": "jane@example.com",
      "role": "shopkeeper",
      "businessType": "shop"
    },
    "availableRoles": ["shopper", "shopkeeper"],
    "accessToken": "<new-access-token>"
  },
  "message": "Role switched successfully",
  "success": true
}
```

After success, replace the locally stored access token with
`data.accessToken` and update the app's active user role from
`data.user.role`. When using cookie authentication, the server also updates the
access-token cookie. The refresh token is intentionally left unchanged; future
token refreshes use the account's current role.

The operation is idempotent: requesting the current role succeeds and returns
the current account state.

## Flutter behavior and existing flows

1. Keep one account/session and one active role. Do not model this as separate
   shopper and shopkeeper accounts.
2. On app launch/login, read `user.role` and `availableRoles` from `/auth/me`.
   After switching, update local state from the switch response and use the new
   access token for subsequent bearer-authenticated requests.
3. If a shopper has not registered a shop, offer the existing shop registration
   flow (`POST /api/shopkeepers/register`) rather than allowing a shopkeeper
   mode switch. Shop registration continues to enforce its existing wallet
   balance and validation requirements. Registering the first shop may
   automatically change `user.role` to `shopkeeper`; refresh the profile with
   `GET /api/auth/me` after registration before updating the app's active mode.
4. A shopper or shopkeeper can record a Self-Service Saving purchase with
   `POST /api/purchases/self`; it supports the same categories as
   `POST /api/purchases` and applies each category's configured company rate to
   the caller's main wallet. The full purchase amount contributes to the
   caller's active token. A shopkeeper can also record shop sales via
   `POST /api/purchases`. Switching modes does not erase the other mode's data.
5. Existing shop endpoints such as `GET /api/shopkeepers/mine` continue to
   return the authenticated owner's shops. Preserve these in the UI when
   switching modes.
6. `/api/purchases/me`, `/api/purchases/history`, and
   `/api/purchases/stats` are mode-sensitive: shopkeeper mode returns sales
   submitted by that shopkeeper, while shopper mode returns purchases made by
   that shopper.

## Errors

- `401`: missing, invalid, or expired access token. Use the existing refresh
  token flow, then retry as usual.
- `403`: the account is blocked/deactivated, is not a shopper/shopkeeper, or
  does not have shopkeeper eligibility when requesting shopkeeper mode.
- `422`: invalid request body. `role` must be exactly `shopper` or
  `shopkeeper`.

No database migration or app-wide endpoint changes are required to enable this
flow.
