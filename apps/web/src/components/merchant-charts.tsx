'use client';

import { useState, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMinor } from '@sika/shared/money';
import { SikaCard } from '@sika/ui';

export interface DashboardChartsData {
  days: 7 | 30 | 90;
  moneyInOut: Array<{ day: string; moneyInMinor: string; moneyOutMinor: string }>;
  networkMix: Array<{
    rail: string;
    label: string;
    count: number;
    volumeMinor: string;
    percent: number;
  }>;
  successRate: {
    overallPer100: number;
    attempted: number;
    succeeded: number;
    series: Array<{ day: string; attempted: number; succeeded: number; ratePct: number }>;
  };
  payoutsOverTime: Array<{ day: string; amountMinor: string; count: number }>;
  busiestHours: Array<{ hour: number; label: string; count: number; volumeMinor: string }>;
}

// Colour-blind-safe palette (Sika green + Okabe-Ito)
const COLOR_MONEY_IN = '#0F3D2E';
const COLOR_MONEY_OUT = '#D55E00';
const COLOR_LINE = '#0072B2';
const COLOR_PAYOUT = '#E69F00';
const NETWORK_COLORS: Record<string, string> = {
  mtn_momo: '#E69F00',
  telecel_cash: '#D55E00',
  at_money: '#0072B2',
  cards: '#0F3D2E',
};

function minorToChartGhs(minorStr: string): number {
  const n = BigInt(minorStr || '0');
  const whole = n / 100n;
  const rem = Number(n % 100n);
  return Number(whole) + rem / 100;
}

function ChartCard({
  title,
  subtitle,
  testId,
  chart,
  table,
}: {
  title: string;
  subtitle?: string;
  testId: string;
  chart: ReactNode;
  table: ReactNode;
}) {
  const [showTable, setShowTable] = useState(false);

  return (
    <SikaCard>
      <div data-testid={testId} className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold" style={{ color: '#14201B' }}>
              {title}
            </h2>
            {subtitle && <p className="text-xs opacity-75 mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-pressed={showTable}
            className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border cursor-pointer"
            style={{ borderColor: '#CBBCA2', color: '#14201B' }}
          >
            {showTable ? 'Chart view' : 'Table view'}
          </button>
        </div>

        {showTable ? <div className="overflow-x-auto">{table}</div> : chart}
      </div>
    </SikaCard>
  );
}

export function MerchantCharts({
  charts,
  days,
  onDaysChange,
  livemode = true,
}: {
  charts: DashboardChartsData;
  days: 7 | 30 | 90;
  onDaysChange: (d: 7 | 30 | 90) => void;
  livemode?: boolean;
}) {
  const moneyInOutData = charts.moneyInOut.map((d) => ({
    day: d.day.slice(5),
    fullDay: d.day,
    moneyIn: minorToChartGhs(d.moneyInMinor),
    moneyOut: minorToChartGhs(d.moneyOutMinor),
    moneyInMinor: d.moneyInMinor,
    moneyOutMinor: d.moneyOutMinor,
  }));

  const payoutsData = charts.payoutsOverTime.map((d) => ({
    day: d.day.slice(5),
    fullDay: d.day,
    amount: minorToChartGhs(d.amountMinor),
    amountMinor: d.amountMinor,
    count: d.count,
  }));

  const hoursData = charts.busiestHours.map((h) => ({
    label: h.label,
    count: h.count,
    volumeMinor: h.volumeMinor,
  }));

  const networkData = charts.networkMix.map((n) => ({
    ...n,
    value: Number(BigInt(n.volumeMinor || '0')) || n.count,
  }));

  const successSentence =
    charts.successRate.attempted === 0
      ? 'No payment attempts in this period yet.'
      : `${charts.successRate.overallPer100} of every 100 payments went through`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold" style={{ color: '#0F3D2E' }}>
          How your business is doing
        </h2>
        <div className="flex items-center gap-2" role="group" aria-label="Chart date range">
          {([7, 30, 90] as const).map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => onDaysChange(opt)}
              aria-pressed={days === opt}
              className="min-h-[44px] px-4 rounded-xl text-xs font-bold border cursor-pointer"
              style={{
                backgroundColor: days === opt ? '#0F3D2E' : '#FBF7F0',
                color: days === opt ? '#F3EBDD' : '#14201B',
                borderColor: '#CBBCA2',
              }}
            >
              {opt} days
            </button>
          ))}
        </div>
      </div>

      {/* 1. Money in vs money out per day */}
      <ChartCard
        title="Money in vs money out"
        subtitle={`Daily net payments received vs payouts & refunds (${days} days)`}
        testId="chart-money-in-out"
        chart={
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={moneyInOutData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5DAC6" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#14201B' }} />
                <YAxis tick={{ fontSize: 11, fill: '#14201B' }} />
                <Tooltip
                  formatter={(_val, name, item) => {
                    const p = item?.payload as { moneyInMinor: string; moneyOutMinor: string } | undefined;
                    if (!p) return '';
                    return name === 'Money in'
                      ? formatMinor(p.moneyInMinor)
                      : formatMinor(p.moneyOutMinor);
                  }}
                />
                <Legend />
                <Bar dataKey="moneyIn" name="Money in" fill={COLOR_MONEY_IN} radius={[4, 4, 0, 0]} />
                <Bar dataKey="moneyOut" name="Money out" fill={COLOR_MONEY_OUT} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        }
        table={
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                <th className="py-1.5 pr-3">Day</th>
                <th className="py-1.5 pr-3">Money in</th>
                <th className="py-1.5">Money out</th>
              </tr>
            </thead>
            <tbody>
              {charts.moneyInOut.map((r) => (
                <tr key={r.day} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                  <td className="py-1.5 pr-3">{r.day}</td>
                  <td className="py-1.5 pr-3 font-medium">{formatMinor(r.moneyInMinor)}</td>
                  <td className="py-1.5 font-medium">{formatMinor(r.moneyOutMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 2. Payments by network (donut) */}
        <ChartCard
          title="Payments by network"
          subtitle="MTN MoMo, Telecel Cash, AT Money, and cards"
          testId="chart-network-mix"
          chart={
            networkData.length === 0 ? (
              <p className="text-sm opacity-70 py-10 text-center">No payments in this period yet.</p>
            ) : (
              <div className="space-y-3">
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={networkData}
                        dataKey="value"
                        nameKey="label"
                        innerRadius={52}
                        outerRadius={82}
                        paddingAngle={2}
                      >
                        {networkData.map((entry) => (
                          <Cell
                            key={entry.rail}
                            fill={NETWORK_COLORS[entry.rail] ?? '#0072B2'}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(_v, _n, item) => {
                          const p = item?.payload as {
                            label: string;
                            volumeMinor: string;
                            percent: number;
                          };
                          return [`${formatMinor(p.volumeMinor)} (${p.percent}%)`, p.label];
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {charts.networkMix.map((n) => (
                    <div key={n.rail} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-black/5">
                      <span className="flex items-center gap-1.5 font-semibold">
                        <span
                          className="inline-block w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: NETWORK_COLORS[n.rail] ?? '#0072B2' }}
                        />
                        {n.label}
                      </span>
                      <span>
                        {formatMinor(n.volumeMinor)} ({n.percent}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )
          }
          table={
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                  <th className="py-1.5 pr-3">Network</th>
                  <th className="py-1.5 pr-3">Payments</th>
                  <th className="py-1.5 pr-3">Amount</th>
                  <th className="py-1.5">Share</th>
                </tr>
              </thead>
              <tbody>
                {charts.networkMix.map((n) => (
                  <tr key={n.rail} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                    <td className="py-1.5 pr-3 font-medium">{n.label}</td>
                    <td className="py-1.5 pr-3">{n.count}</td>
                    <td className="py-1.5 pr-3">{formatMinor(n.volumeMinor)}</td>
                    <td className="py-1.5">{n.percent}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />

        {/* 3. Success rate over time */}
        <ChartCard
          title="Success rate over time"
          subtitle={successSentence}
          testId="chart-success-rate"
          chart={
            charts.successRate.series.length === 0 ? (
              <p className="text-sm opacity-70 py-10 text-center">No payment attempts yet.</p>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={charts.successRate.series}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5DAC6" />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#14201B' }} />
                    <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11, fill: '#14201B' }} />
                    <Tooltip
                      formatter={(val, _n, item) => {
                        const p = item?.payload as { succeeded: number; attempted: number } | undefined;
                        return [`${val}% (${p?.succeeded ?? 0}/${p?.attempted ?? 0})`, 'Success rate'];
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="ratePct"
                      name="Success rate"
                      stroke={COLOR_LINE}
                      strokeWidth={2.5}
                      dot={{ r: 3 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )
          }
          table={
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                  <th className="py-1.5 pr-3">Day</th>
                  <th className="py-1.5 pr-3">Went through</th>
                  <th className="py-1.5">Rate</th>
                </tr>
              </thead>
              <tbody>
                {charts.successRate.series.map((s) => (
                  <tr key={s.day} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                    <td className="py-1.5 pr-3">{s.day}</td>
                    <td className="py-1.5 pr-3">
                      {s.succeeded} / {s.attempted}
                    </td>
                    <td className="py-1.5 font-medium">{s.ratePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />

        {/* 4. Payouts to your bank over time */}
        <ChartCard
          title="Payouts to your bank"
          subtitle="Paid settlements sent to your bank or MoMo account"
          testId="chart-payouts"
          chart={
            !livemode ? (
              <p className="text-sm opacity-75 py-10 text-center">Payouts start once you&apos;re live</p>
            ) : payoutsData.length === 0 ? (
              <p className="text-sm opacity-70 py-10 text-center">No paid payouts in this period yet.</p>
            ) : (
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={payoutsData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5DAC6" />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#14201B' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#14201B' }} />
                    <Tooltip
                      formatter={(_v, _n, item) => {
                        const p = item?.payload as { amountMinor: string; count: number } | undefined;
                        return p ? `${formatMinor(p.amountMinor)} (${p.count} payout)` : '';
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="amount"
                      name="Payouts"
                      stroke={COLOR_PAYOUT}
                      fill={COLOR_PAYOUT}
                      fillOpacity={0.25}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )
          }
          table={
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                  <th className="py-1.5 pr-3">Day</th>
                  <th className="py-1.5 pr-3">Count</th>
                  <th className="py-1.5">Amount</th>
                </tr>
              </thead>
              <tbody>
                {charts.payoutsOverTime.map((p) => (
                  <tr key={p.day} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                    <td className="py-1.5 pr-3">{p.day}</td>
                    <td className="py-1.5 pr-3">{p.count}</td>
                    <td className="py-1.5 font-medium">{formatMinor(p.amountMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />

        {/* 5. Busiest hours of the day */}
        <ChartCard
          title="Busiest hours of the day"
          subtitle="When customers pay you most (Ghana time)"
          testId="chart-busiest-hours"
          chart={
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={hoursData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5DAC6" />
                  <XAxis dataKey="label" interval={3} tick={{ fontSize: 11, fill: '#14201B' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#14201B' }} />
                  <Tooltip
                    formatter={(val, _n, item) => {
                      const p = item?.payload as { volumeMinor: string } | undefined;
                      return [`${val} payments (${formatMinor(p?.volumeMinor ?? '0')})`, 'Activity'];
                    }}
                  />
                  <Bar dataKey="count" name="Payments" fill={COLOR_LINE} radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b" style={{ borderColor: '#DDD2BE' }}>
                  <th className="py-1.5 pr-3">Hour (Ghana)</th>
                  <th className="py-1.5 pr-3">Payments</th>
                  <th className="py-1.5">Amount</th>
                </tr>
              </thead>
              <tbody>
                {charts.busiestHours.map((h) => (
                  <tr key={h.hour} className="border-b" style={{ borderColor: '#F0E7D8' }}>
                    <td className="py-1.5 pr-3">{h.label}</td>
                    <td className="py-1.5 pr-3">{h.count}</td>
                    <td className="py-1.5 font-medium">{formatMinor(h.volumeMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>
    </div>
  );
}
