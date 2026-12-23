import type { ReactNode } from 'react'

import type { ChartType } from './spec'

// Glyphs of the seven chart types (2026-12-15, result charts), newly drawn at 24px. Material Symbols does not have all
// seven as one set. The color is currentColor and the wrapping box sets the size. They are decorative, so they are
// aria-hidden; the button says the name.

function Glyph({ children, stroked = false }: { children: ReactNode; stroked?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      {...(stroked
        ? { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }
        : { fill: 'currentColor' })}
    >
      {children}
    </svg>
  )
}

export function KindIcon({ type }: { type: ChartType }) {
  switch (type) {
    case 'bar':
      return (
        <Glyph>
          <rect x="4" y="11" width="4" height="9" rx="1" />
          <rect x="10" y="5" width="4" height="15" rx="1" />
          <rect x="16" y="8" width="4" height="12" rx="1" />
        </Glyph>
      )
    case 'line':
      return (
        <Glyph stroked>
          <path d="M3 17l5-6 4 3 4-7 5 4" />
        </Glyph>
      )
    case 'area':
      return (
        <Glyph>
          <path d="M3 20v-6l5-5 4 3 4-6 5 4v10z" fillOpacity={0.4} />
          <path
            d="M3 14l5-5 4 3 4-6 5 4"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Glyph>
      )
    case 'donut':
      return (
        <svg
          aria-hidden="true"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={4}
        >
          <circle cx="12" cy="12" r="7" strokeOpacity={0.4} />
          <path d="M12 5a7 7 0 0 1 7 7" />
        </svg>
      )
    case 'scatter':
      return (
        <Glyph>
          <circle cx="6" cy="16" r="2" />
          <circle cx="10" cy="9" r="2" />
          <circle cx="14" cy="14" r="2" />
          <circle cx="18" cy="6" r="2" />
          <circle cx="18" cy="17" r="2" />
        </Glyph>
      )
    case 'kpi':
      return (
        <Glyph>
          <text
            x="12"
            y="16.5"
            textAnchor="middle"
            fontSize="11"
            fontWeight="700"
            fontFamily="Roboto, Arial, sans-serif"
          >
            123
          </text>
        </Glyph>
      )
    default:
      return (
        <Glyph>
          <rect x="3" y="14" width="4" height="6" />
          <rect x="7.5" y="8" width="4" height="12" />
          <rect x="12" y="4" width="4" height="16" />
          <rect x="16.5" y="11" width="4" height="9" />
        </Glyph>
      )
  }
}
