import { ImageResponse } from 'next/og';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '64px',
          backgroundColor: '#F3EBDD',
          color: '#14201B',
          borderTop: '16px solid #0F3D2E',
          borderBottom: '16px solid #E2A72E',
        }}
      >
        <div style={{ fontSize: 28, fontWeight: 700, color: '#9E3822', marginBottom: 16 }}>
          SIKA · GHANA PAYMENT GATEWAY
        </div>
        <div style={{ fontSize: 68, fontWeight: 800, lineHeight: 1.1, color: '#0F3D2E' }}>
          Get paid the way Ghana pays.
        </div>
        <div style={{ fontSize: 30, marginTop: 24, color: '#14201B' }}>
          MTN MoMo · Telecel Cash · AT Money · Cards · Double-Entry Ledger
        </div>
      </div>
    ),
    { ...size },
  );
}
