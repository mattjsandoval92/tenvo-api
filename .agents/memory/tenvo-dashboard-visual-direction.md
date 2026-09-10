---
name: Tenvo dashboard visual direction
description: Records the approved reference direction and the design-system constraint for the operations dashboard.
---

The Tenvo operations dashboard should use a Stripe-inspired visual direction while remaining an original Tenvo product: precise hierarchy, compact information density, neutral layered surfaces, cool restrained accents, crisp borders, and restrained radii and shadows. Keep shadcn as the component and semantic-token foundation.

**Why:** The user rejected the heavier black-and-orange rewards-app treatment and explicitly requested a Stripe-like dashboard implemented with shadcn.

**How to apply:** Extend the existing shadcn primitives and tokens rather than introducing a competing component system. Prefer readable tables on larger screens and compact record layouts on phones when tables would require horizontal scrolling.