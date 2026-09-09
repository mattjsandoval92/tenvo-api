---
name: Skytab integration boundary
description: Product boundary between Tenvo membership operations and future Skytab/Shift4 integrations.
---

Tenvo should own membership plans, member identity, entitlements, passes, benefit balances, and operational redemption. Skytab/Shift4 should remain the system of record for ordering, menus and modifiers, availability, gift cards, and generalized loyalty.

**Why:** Full Skytab API access requires ecosystem approval, and duplicating its restaurant-commerce capabilities would create conflicting records and unnecessary MVP scope.

**How to apply:** Keep manual lookup and redemption functional as the fallback. Add future POS work behind adapter boundaries after approved API documentation and credentials are available; do not build parallel ordering, gift-card, or broad loyalty systems first.