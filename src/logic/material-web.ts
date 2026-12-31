"use client";

import { useEffect } from "react";

/**
 * Client-side loader for the Material Web (`@material/web`) custom elements.
 * Element definitions are imported dynamically so server rendering never
 * touches `customElements`. Call `useMaterialWeb()` once per screen.
 */

let registered: Promise<void> | null = null;

export function loadMaterialWeb(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (!registered) {
    registered = Promise.all([
      import("@material/web/button/filled-button.js"),
      import("@material/web/button/filled-tonal-button.js"),
      import("@material/web/button/outlined-button.js"),
      import("@material/web/button/text-button.js"),
      import("@material/web/iconbutton/icon-button.js"),
      import("@material/web/iconbutton/filled-tonal-icon-button.js"),
      import("@material/web/textfield/filled-text-field.js"),
      import("@material/web/select/filled-select.js"),
      import("@material/web/select/select-option.js"),
      import("@material/web/switch/switch.js"),
      import("@material/web/chips/filter-chip.js"),
      import("@material/web/chips/assist-chip.js"),
      import("@material/web/chips/chip-set.js"),
      import("@material/web/labs/card/filled-card.js"),
      import("@material/web/labs/card/elevated-card.js"),
      import("@material/web/labs/card/outlined-card.js"),
    ])
      .then(() => undefined)
      .catch((error: unknown) => {
        console.error("Could not load Material Web components", error);
      });
  }
  return registered;
}

export function useMaterialWeb(): void {
  useEffect(() => {
    void loadMaterialWeb();
  }, []);
}
