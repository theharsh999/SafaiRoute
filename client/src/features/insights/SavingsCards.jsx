// OWNER: Person 3
import { Route, Fuel, IndianRupee, Leaf } from 'lucide-react';
import StatCard from '../../components/StatCard';

function isValidNumber(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

function formatMetric(value, suffix = '') {
  if (!isValidNumber(value)) return '-';
  return `${Number(value)}${suffix}`;
}

function formatRupees(value) {
  if (!isValidNumber(value)) return '-';
  const num = Number(value);
  return num < 0 ? `-₹${Math.abs(num)}` : `₹${num}`;
}

export default function SavingsCards({ savings, loading }) {
  const kmSaved =
    isValidNumber(savings?.fixedKm) && isValidNumber(savings?.optimizedKm)
      ? Math.round((Number(savings.fixedKm) - Number(savings.optimizedKm)) * 100) / 100
      : null;

  return (
    <div>
      <div className="card-header" style={{ marginBottom: '12px' }}>
        <h2 className="card-title">Estimated Savings (simulation)</h2>
        <span style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
          {loading ? 'Loading...' : 'Calculated once routing & fixed baseline run'}
        </span>
      </div>
      <div className="stats-grid">
        <StatCard
          label="Distance Saved (km)"
          value={loading ? '...' : formatMetric(kmSaved, ' km')}
          sub="Fixed vs Optimized"
          icon={Route}
        />
        <StatCard
          label="Fuel Saved (L)"
          value={loading ? '...' : formatMetric(savings?.litres, ' L')}
          sub="Diesel consumption"
          icon={Fuel}
        />
        <StatCard
          label="Cost Saved (₹)"
          value={loading ? '...' : formatRupees(savings?.rupees)}
          sub="Estimated fuel cost"
          icon={IndianRupee}
        />
        <StatCard
          label="CO₂ Avoided (kg)"
          value={loading ? '...' : formatMetric(savings?.co2Kg, ' kg')}
          sub="2.68 kg CO₂ / L diesel"
          icon={Leaf}
        />
      </div>
    </div>
  );
}
