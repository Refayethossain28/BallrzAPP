'use client'

// Apple In-App Purchase for the ApexFX iPhone app, through the RevenueCat
// Capacitor plugin that apexfx-ios ships (@revenuecat/purchases-capacitor).
// The site runs inside that app's web view, so it reaches the native plugin
// through Capacitor's bridge; in a normal browser none of this is available.
//
// RevenueCat is configured with the Firebase uid as its app user id, so a
// purchase belongs to the ApexFX account (and works on the web too). The
// server then confirms it with RevenueCat (src/server/billing.ts).
//
// Only the calls and fields used here are typed; names follow the plugin's
// definitions (PurchasesPlugin in its dist/esm/definitions.d.ts).

interface StoreProduct {
  identifier: string
  title: string
  priceString: string
  subscriptionPeriod: string | null      // ISO 8601, e.g. "P1M", "P1Y"
  introPrice: { price: number; periodNumberOfUnits: number; periodUnit: string } | null
}
interface StorePackage {
  identifier: string
  packageType: string                    // "MONTHLY", "ANNUAL", ...
  product: StoreProduct
}
interface PurchasesLite {
  configure(options: { apiKey: string; appUserID: string }): Promise<void>
  logIn(options: { appUserID: string }): Promise<unknown>
  getOfferings(): Promise<{ current: { availablePackages: StorePackage[] } | null }>
  purchasePackage(options: { aPackage: StorePackage }): Promise<unknown>
  restorePurchases(): Promise<unknown>
}

export interface IapPlan {
  id: 'monthly' | 'yearly'
  pkg: StorePackage
  priceString: string
  periodLabel: string                    // "month" or "year"
  freeTrial: string | null               // e.g. "1 week free", when Apple offers one
}

let plugin: PurchasesLite | null = null
let configuredFor: string | null = null

async function purchases(): Promise<PurchasesLite | null> {
  if (typeof window === 'undefined') return null
  const { Capacitor, registerPlugin } = await import('@capacitor/core')
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('Purchases')) return null
  plugin ??= registerPlugin<PurchasesLite>('Purchases')
  return plugin
}

// True inside an iPhone app build that includes the purchase plugin.
export async function iapSupported(): Promise<boolean> {
  return (await purchases()) !== null
}

async function ready(apiKey: string, uid: string): Promise<PurchasesLite> {
  const p = await purchases()
  if (!p) throw new Error('Purchases aren’t available on this device.')
  if (configuredFor === uid) return p
  if (configuredFor === null) await p.configure({ apiKey, appUserID: uid })
  else await p.logIn({ appUserID: uid })
  configuredFor = uid
  return p
}

function trialText(intro: StoreProduct['introPrice']): string | null {
  if (!intro || intro.price !== 0) return null
  const n = intro.periodNumberOfUnits
  const unit = intro.periodUnit.toLowerCase()   // DAY, WEEK, MONTH, YEAR
  return `${n} ${unit}${n === 1 ? '' : 's'} free`
}

// Monthly and yearly Pro, with Apple's prices for the user's country.
export async function loadPlans(apiKey: string, uid: string): Promise<IapPlan[]> {
  const p = await ready(apiKey, uid)
  const offerings = await p.getOfferings()
  const plans: IapPlan[] = []
  for (const pkg of offerings.current?.availablePackages ?? []) {
    const yearly = pkg.packageType === 'ANNUAL' || pkg.product.subscriptionPeriod === 'P1Y'
    const monthly = pkg.packageType === 'MONTHLY' || pkg.product.subscriptionPeriod === 'P1M'
    if (!yearly && !monthly) continue
    plans.push({
      id: yearly ? 'yearly' : 'monthly',
      pkg,
      priceString: pkg.product.priceString,
      periodLabel: yearly ? 'year' : 'month',
      freeTrial: trialText(pkg.product.introPrice),
    })
  }
  return plans.sort((a, b) => (a.id === 'monthly' ? -1 : 1) - (b.id === 'monthly' ? -1 : 1))
}

function cancelled(err: unknown): boolean {
  const e = err as { userCancelled?: boolean; code?: unknown; data?: { userCancelled?: boolean; code?: unknown } }
  return e?.userCancelled === true || e?.data?.userCancelled === true ||
    String(e?.code) === '1' || String(e?.data?.code) === '1'   // PURCHASE_CANCELLED_ERROR
}

// Returns false if the user backed out of Apple's purchase sheet.
export async function buyPlan(apiKey: string, uid: string, plan: IapPlan): Promise<boolean> {
  const p = await ready(apiKey, uid)
  try {
    await p.purchasePackage({ aPackage: plan.pkg })
    return true
  } catch (err) {
    if (cancelled(err)) return false
    throw err
  }
}

export async function restore(apiKey: string, uid: string): Promise<void> {
  const p = await ready(apiKey, uid)
  await p.restorePurchases()
}
