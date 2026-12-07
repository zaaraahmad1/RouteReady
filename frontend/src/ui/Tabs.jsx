import { NavLink } from "react-router-dom";
import "./feedback.css";

/* Page tabs for an area, e.g. "My rides" and "Weekly schedule". items: [{ to, label, end?, badge? }] */
export default function Tabs({ items, label }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((it) => (
        <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => `tab${isActive ? " tab-active" : ""}`}>
          {it.label}
          {it.badge > 0 && (
            <span className="tab-badge" aria-label={`, ${it.badge} waiting`}>
              {it.badge}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}
