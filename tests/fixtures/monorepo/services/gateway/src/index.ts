declare interface Queue<T> {
  send(message: T): Promise<void>;
}

export interface GatewayEnv {
  /**
   * @pragma:key
   *   type: plain
   *   owner: platform
   */
  PUBLIC_ORIGIN: string;
  BILLING_JOBS: Queue<unknown>;
}

/**
 * @pragma:calls
 *   calls: srn:service:billing
 *   via: https
 *   contract: srn:contract:billing/charge
 * @pragma:uses
 *   uses: srn:flag:gateway/checkout_v2
 */
export function routeCheckout(): void {}

/**
 * @pragma:emits
 *   queue: billing-jobs
 *   emits:
 *     - billing.charge_requested@1
 */
export function enqueueCharge(): void {}
