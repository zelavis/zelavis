/** Shared planning/input bound. Host capacity and the Project budget still apply. */
export const FABRIC_MAX_REPLICAS = 1_000;

export function validWorkerSlot(value: string) {
  return /^[1-9][0-9]{0,2}$/.test(value) && Number(value) < FABRIC_MAX_REPLICAS;
}
