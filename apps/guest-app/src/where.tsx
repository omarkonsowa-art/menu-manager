import type { SavedAddress } from "./store";

/** Building, floor and flat go into the one address line the API takes, labelled in the guest's language. */
export function addressText(a: SavedAddress, labels: { building: string; floor: string; flat: string }): string {
  return [a.street, a.building && `${labels.building} ${a.building}`, a.floor && `${labels.floor} ${a.floor}`, a.flat && `${labels.flat} ${a.flat}`].filter(Boolean).join("، ");
}
