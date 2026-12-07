import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAll } from '../lib/fetchAll';
import type { Branch } from '../lib/types';
import { money, monthName } from '../lib/format';

// ---- Veri tipleri ----
interface PeriodRow {
  id: string;
  year: number;
  month: number;
}
interface BoxRow {
  id: string;
  branch_id: string;
  place_type: 'dukkan' | 'isyeri' | 'ev' | 'diger';
  place_name: string | null;
  status: 'aktif' | 'kaldirildi';
}
interface CollRow {
  period_id: string;
  box_id: string;
  status: 'bekliyor' | 'toplandi' | 'toplanmadi';
  amount: number | null;
}
interface HandRow {
  branch_id: string;
  amount: number;
  status: 'bekliyor' | 'onaylandi';
  handed_over_at: string;
}

interface BoxStat {
  months: number[]; // 12 ay, seçili yılın toplanan tutarları
  total: number;
  collectedCount: number;
  missedCount: number;
}

const TYPE_LABEL: Record<BoxRow['place_type'], string> = {
  dukkan: 'Dükkân',
  isyeri: 'İşyeri',
  ev: 'Ev',
  diger: 'Diğer',
};
const TYPES = Object.keys(TYPE_LABEL) as BoxRow['place_type'][];

const num = (n: number) => n.toFixed(2).replace('.', ',');

interface Props {
  branches: Branch[];
}

// Kumbara analizi: kumbara bazında aylık gelir, en verimli/verimsiz kumbaralar,
// kumbara türüne göre ortalama gelir ve şube yıllık özeti (CSV).
export function BoxAnalytics({ branches }: Props) {
  const [periods, setPeriods] = useState<PeriodRow[]>([]);
  const [boxes, setBoxes] = useState<BoxRow[]>([]);
  const [colls, setColls] = useState<CollRow[]>([]);
  const [handovers, setHandovers] = useState<HandRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [year, setYear] = useState(0);
  const [selectedBoxId, setSelectedBoxId] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const [ps, bx, cl, ho] = await Promise.all([
          fetchAll<PeriodRow>((a, b) => supabase.from('periods').select('id, year, month').range(a, b)),
          fetchAll<BoxRow>((a, b) =>
            supabase.from('boxes').select('id, branch_id, place_type, place_name, status').range(a, b),
          ),
          fetchAll<CollRow>((a, b) =>
            supabase.from('collections').select('period_id, box_id, status, amount').range(a, b),
          ),
          fetchAll<HandRow>((a, b) =>
            supabase.from('handovers').select('branch_id, amount, status, handed_over_at').range(a, b),
          ),
        ]);
        setPeriods(ps);
        setBoxes(bx);
        setColls(cl);
        setHandovers(ho);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const years = useMemo(() => [...new Set(periods.map((p) => p.year))].sort((a, b) => b - a), [periods]);
  const activeYear = year || years[0] || new Date().getFullYear();
  const periodInfo = useMemo(() => new Map(periods.map((p) => [p.id, p])), [periods]);

  const yearColls = useMemo(
    () => colls.filter((c) => periodInfo.get(c.period_id)?.year === activeYear),
    [colls, periodInfo, activeYear],
  );

  // Her kumbaranın seçili yıldaki aylık ve toplam geliri
  const boxStats = useMemo(() => {
    const map = new Map<string, BoxStat>();
    for (const b of boxes) {
      map.set(b.id, { months: Array(12).fill(0), total: 0, collectedCount: 0, missedCount: 0 });
    }
    for (const c of yearColls) {
      const s = map.get(c.box_id);
      const p = periodInfo.get(c.period_id);
      if (!s || !p) continue;
      if (c.status === 'toplandi') {
        const amt = c.amount ?? 0;
        s.months[p.month - 1] += amt;
        s.total += amt;
        s.collectedCount += 1;
      } else if (c.status === 'toplanmadi') {
        s.missedCount += 1;
      }
    }
    return map;
  }, [boxes, yearColls, periodInfo]);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? '—';

  // Aktif kumbaralar, gelire göre sıralı
  const ranked = useMemo(
    () =>
      boxes
        .filter((b) => b.status === 'aktif')
        .map((b) => ({ box: b, s: boxStats.get(b.id)! }))
        .sort((x, y) => y.s.total - x.s.total),
    [boxes, boxStats],
  );
  const best = ranked.slice(0, 10);
  const worst = [...ranked].reverse().slice(0, 10);

  const currentBoxId = selectedBoxId || ranked[0]?.box.id || '';
  const selected = boxes.find((b) => b.id === currentBoxId) ?? null;
  const selectedStat = selected ? boxStats.get(selected.id) : undefined;
  const monthMax = Math.max(1, ...(selectedStat?.months ?? [0]));

  // Kumbara türüne göre ortalama (sadece aktif kumbaralar)
  const typeStats = TYPES.map((t) => {
    const bs = boxes.filter((b) => b.place_type === t && b.status === 'aktif');
    const total = bs.reduce((s, b) => s + (boxStats.get(b.id)?.total ?? 0), 0);
    const collected = bs.reduce((s, b) => s + (boxStats.get(b.id)?.collectedCount ?? 0), 0);
    return {
      type: t,
      count: bs.length,
      total,
      perBox: bs.length ? total / bs.length : 0,
      perCollection: collected ? total / collected : 0,
    };
  });

  // Şube yıllık özeti
  const branchRows = branches.map((br) => {
    const boxIds = new Set(boxes.filter((b) => b.branch_id === br.id && b.status === 'aktif').map((b) => b.id));
    const cs = yearColls.filter((c) => boxIds.has(c.box_id));
    const collected = cs.filter((c) => c.status === 'toplandi');
    const missed = cs.filter((c) => c.status === 'toplanmadi');
    const total = collected.reduce((s, c) => s + (c.amount ?? 0), 0);
    const yearHand = handovers.filter(
      (h) => h.branch_id === br.id && new Date(h.handed_over_at).getFullYear() === activeYear,
    );
    const approved = yearHand.filter((h) => h.status === 'onaylandi').reduce((s, h) => s + h.amount, 0);
    const pending = yearHand.filter((h) => h.status === 'bekliyor').reduce((s, h) => s + h.amount, 0);
    return {
      name: br.name,
      boxes: boxIds.size,
      collectedCount: collected.length,
      missedCount: missed.length,
      total,
      approved,
      pending,
      remaining: total - approved,
    };
  });

  function exportBranchCsv() {
    const header = [
      'Şube',
      'Aktif kumbara',
      'Toplandı (kayıt)',
      'Toplanmadı (kayıt)',
      'Yıllık toplam',
      'Onaylı teslim',
      'Onay bekleyen teslim',
      'Şubede kalan',
    ];
    const lines = branchRows.map((r) => [
      r.name,
      r.boxes,
      r.collectedCount,
      r.missedCount,
      num(r.total),
      num(r.approved),
      num(r.pending),
      num(r.remaining),
    ]);
    const csv = [header, ...lines]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';'))
      .join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sube-ozet-${activeYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading) return <p className="muted">Kumbara analizi hazırlanıyor…</p>;
  if (err) return <p className="error">{err}</p>;

  const rankRow = (item: { box: BoxRow; s: BoxStat }, i: number) => (
    <tr key={item.box.id}>
      <td>{i + 1}</td>
      <td>{branchName(item.box.branch_id)}</td>
      <td>{item.box.place_name ?? '—'}</td>
      <td>{TYPE_LABEL[item.box.place_type]}</td>
      <td>{money(item.s.total)}</td>
      <td>
        {item.s.collectedCount} / {item.s.collectedCount + item.s.missedCount}
      </td>
    </tr>
  );

  return (
    <div className="box-analytics">
      <div className="form-row" style={{ marginBottom: 12 }}>
        <label className="muted small">
          Yıl{' '}
          <select value={activeYear} onChange={(e) => setYear(Number(e.target.value))}>
            {(years.length ? years : [activeYear]).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Kumbara bazında {activeYear} gelir grafiği</h3>
        <div className="form-row" style={{ marginBottom: 12 }}>
          <select value={currentBoxId} onChange={(e) => setSelectedBoxId(e.target.value)}>
            {ranked.map(({ box }) => (
              <option key={box.id} value={box.id}>
                {branchName(box.branch_id)} · {box.place_name ?? '—'} ({TYPE_LABEL[box.place_type]})
              </option>
            ))}
          </select>
        </div>
        {selected && selectedStat ? (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 160 }}>
              {selectedStat.months.map((v, i) => (
                <div key={i} style={{ flex: 1, textAlign: 'center' }}>
                  <div className="small muted">{v > 0 ? money(v) : ''}</div>
                  <div
                    title={`${monthName(i + 1)}: ${money(v)}`}
                    style={{
                      height: `${Math.round((v / monthMax) * 110)}px`,
                      minHeight: v > 0 ? 2 : 0,
                      borderRadius: '4px 4px 0 0',
                      background: v > 0 ? '#1f6f4a' : '#e5e7eb',
                    }}
                  />
                  <div className="small muted">{monthName(i + 1).slice(0, 3)}</div>
                </div>
              ))}
            </div>
            <p className="muted small" style={{ marginBottom: 0 }}>
              Toplam {money(selectedStat.total)} · toplandı {selectedStat.collectedCount} ay · toplanmadı{' '}
              {selectedStat.missedCount}
            </p>
          </>
        ) : (
          <p className="muted">Aktif kumbara yok.</p>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>En verimli 10 kumbara ({activeYear})</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Şube</th>
                <th>Yer</th>
                <th>Tür</th>
                <th>Toplam</th>
                <th>Toplandı / kayıt</th>
              </tr>
            </thead>
            <tbody>{best.map(rankRow)}</tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>En verimsiz 10 kumbara ({activeYear})</h3>
        <p className="muted small">Taşınma kararı için yardımcı olur. Gelir sıfır olanlar da burada görünür.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Şube</th>
                <th>Yer</th>
                <th>Tür</th>
                <th>Toplam</th>
                <th>Toplandı / kayıt</th>
              </tr>
            </thead>
            <tbody>{worst.map(rankRow)}</tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Kumbara türüne göre ortalama gelir ({activeYear})</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Tür</th>
                <th>Aktif kumbara</th>
                <th>Toplam</th>
                <th>Kumbara başına ortalama</th>
                <th>Toplama başına ortalama</th>
              </tr>
            </thead>
            <tbody>
              {typeStats.map((t) => (
                <tr key={t.type}>
                  <td>{TYPE_LABEL[t.type]}</td>
                  <td>{t.count}</td>
                  <td>{money(t.total)}</td>
                  <td>{money(t.perBox)}</td>
                  <td>{money(t.perCollection)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Şube karşılaştırması ({activeYear})</h3>
          <button className="ghost" onClick={exportBranchCsv}>CSV indir</button>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Şube</th>
                <th>Aktif kumbara</th>
                <th>Toplandı</th>
                <th>Toplanmadı</th>
                <th>Yıllık toplam</th>
                <th>Onaylı teslim</th>
                <th>Onay bekleyen</th>
                <th>Şubede kalan</th>
              </tr>
            </thead>
            <tbody>
              {branchRows.map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td>{r.boxes}</td>
                  <td>{r.collectedCount}</td>
                  <td>{r.missedCount}</td>
                  <td>{money(r.total)}</td>
                  <td>{money(r.approved)}</td>
                  <td>{money(r.pending)}</td>
                  <td>{money(r.remaining)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
