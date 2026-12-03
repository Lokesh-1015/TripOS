import { Controller, Get } from "@nestjs/common";
import { Public } from "../auth/session.guard.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { RatesService } from "../rates/rates.service.js";

export interface PublicStats {
  /** Every trip ever created. */
  trips: number;
  /** Accounts that finished setting up and haven't been deleted. */
  travellers: number;
  /** All expenses ever split, in rupees, converted at today's rates. Other currencies are left out if rates aren't available. */
  splitInr: number;
}

// The sign-in pages ask for these on every visit, so the database is asked at most once every ten minutes.
const FRESH_MS = 10 * 60 * 1000;

/** Totals across all of TripOS for the sign-in pages. Counts only: nothing about any one person or trip. */
@Public()
@Controller("stats")
export class StatsController {
  private cached: { at: number; stats: PublicStats } | null = null;
  private pending: Promise<PublicStats> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rates: RatesService,
  ) {}

  @Get()
  async get(): Promise<PublicStats> {
    if (this.cached && Date.now() - this.cached.at < FRESH_MS) return this.cached.stats;
    this.pending ??= this.compute().finally(() => {
      this.pending = null;
    });
    const stats = await this.pending;
    this.cached = { at: Date.now(), stats };
    return stats;
  }

  private async compute(): Promise<PublicStats> {
    const [trips, travellers, sums] = await Promise.all([
      this.prisma.trip.count(),
      this.prisma.user.count({ where: { deletedAt: null, onboarded: true } }),
      this.prisma.expense.groupBy({ by: ["tripId"], _sum: { amountMinor: true } }),
    ]);
    const currencies = await this.prisma.trip.findMany({ where: { id: { in: sums.map((s) => s.tripId) } }, select: { id: true, currency: true } });
    const currencyOf = new Map(currencies.map((t) => [t.id, t.currency]));
    const byCurrency = new Map<string, number>();
    for (const s of sums) {
      const currency = currencyOf.get(s.tripId) ?? "INR";
      byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + (s._sum.amountMinor ?? 0) / 100);
    }
    const rates = byCurrency.size > (byCurrency.has("INR") ? 1 : 0) ? (await this.rates.latest())?.rates : undefined;
    let splitInr = 0;
    for (const [currency, amount] of byCurrency) {
      if (currency === "INR") splitInr += amount;
      else if (rates?.[currency] && rates.INR) splitInr += (amount / rates[currency]) * rates.INR;
    }
    return { trips, travellers, splitInr: Math.round(splitInr) };
  }
}
