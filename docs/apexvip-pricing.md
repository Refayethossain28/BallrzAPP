# ApexVIP pricing: rate card and the Congestion Charge

Fares come from the rate card in Firestore `settings/pricing`, edited on the
admin console's **Pricing** screen. The client app reads it when it starts.

## One set of defaults

`apexvip-web/src/pricing/rateCard.ts` (in `apexvip-engine.js`) holds the
defaults and one rule, used by both the admin screen and the client:

- A saved price is used when it's a number above £0.
- £0 is also allowed for the optional extras, where it means "none": flag-fall,
  evening supplement, weekend surcharge and the Congestion Charge.
- Anything else (missing, blank, negative, or a £0 price) uses the default.

So each admin box shows exactly what the client charges. Save refuses a blank,
negative or £0 price and outlines the box in red, so a half-filled form can
never quote £0.

| Point-to-point | S-Class | V-Class |
| --- | --- | --- |
| Flag-fall | £10 | £13 |
| Per km | £2.20 | £2.75 |
| Per minute | £0.32 | £0.40 |
| Minimum fare | £38 | £50 |

Fare = flag-fall + km × rate + minutes × rate, at least the minimum, plus the
evening supplement (22:00–06:00) and the weekend surcharge (Friday–Sunday),
rounded up to the next £5.

## Airport fares

Trips to and from Heathrow, Gatwick, Stansted, Luton and London City use the
admin's **Per-Airport Fixed Rates** (`heathrow_s`, `gatwick_v`, …) instead of
the distance formula when:

- **exactly one end is one of those airports**: the Airport tab's terminal,
  or a one-way pickup or destination that names the airport (so arrivals
  booked as one way get the same price), and
- **the other end is within 20 miles of central London** (Charing Cross),
  judged from the geocoded address. If the route can't be looked up, the fixed
  fare applies.

Airport to airport, and pickups further out, are priced by distance.

On top of the fixed rate come the evening supplement and weekend surcharge (a
fixed rate with neither stays exactly as set; otherwise the total is rounded up
to the next £5), then busy-time pricing if it's on, then the Congestion Charge
when the route enters the zone. The guest sees "fixed Heathrow fare" under the
live price and on the vehicle screen.

`apexvip-web/src/pricing/airports.ts` (`airportFor`, `fixedAirportFor`) holds
the rules. The Standard Rates **Private aviation** row (`airport_s`/`airport_v`)
is now only used for private-terminal bookings and for one-way trips whose route
can't be worked out.

## Busy-time pricing

Off by default. The admin **Pricing** screen's **Supplements & Surcharges**
box has **Busy-time pricing: most a fare can rise**, in percent (`surge_max_pct`):

- **0** (the default) switches it off: fares never rise at busy times.
- **1 to 200** switches it on. At busy times a one-way or airport fare is
  multiplied by the demand model's figure (`ApexCore.apexYield`: hour of day,
  day of week and event dates such as Christmas), but never by more than
  1 + limit / 100. So 50 means at most 1.5×, and 200, the most allowed, 3×.

The multiplier applies after the evening supplement and weekend surcharge and
is rounded up to the next £5; the Congestion Charge is then added as it is.
The fallback flat airport rate, used when the route can't be worked out, is
multiplied the same way. Hourly and full-day hires never change.

When it's in the price, the guest sees "Busy time · fares are 1.5× the usual"
on the vehicle screen, a note under the live fare on the booking form, and an
"incl. busy-time pricing" line on the review receipt. When it isn't, nothing
is shown. `cappedSurge` in `apexvip-web/src/pricing/rateCard.ts` holds the rule.

## London Congestion Charge

`apexvip-web/src/pricing/congestion.ts`. The admin amount (`cc_charge`, default
£18, TfL's charge from January 2026) is added to point-to-point and airport
fares when both:

- **The route enters the zone.** The client asks OSRM for the simplified road
  shape and checks whether any point is inside the zone or any leg crosses its
  edge. Without a road route, it uses the straight line from pickup to drop-off.
- **The trip runs while the zone is charging**, from pickup to expected arrival:
  07:00–18:00 Monday to Friday, 12:00–18:00 at weekends and on bank holidays,
  and never from Christmas Day to the New Year's Day bank holiday. England's
  regular bank holidays are worked out each year; one-off extra ones are not.

The zone outline follows the Inner Ring Road junction to junction, to within
about 100 m. The boundary roads are free to drive, and a route that only runs
along them may be judged either way.

The charge is added after the £5 rounding and isn't marked up by the weekend
surcharge. The guest sees it on the vehicle screen and as its own line in the
booking summary. Each vehicle pays it, so a convoy pays it once per van.

The booking stores it as `congestionCharge`. Clients and drivers can't change
it afterwards (`firestore.rules`), and the driver is paid all of it on top of
their share of the rest (`driverEarning`, capped at £30 and at the fare).

Hourly and full-day hires don't add it, because their route isn't known in
advance.

Set the amount to £0 on the Pricing screen to switch it off.
