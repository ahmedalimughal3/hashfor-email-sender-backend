// The backend serves only the API; the UI is the separate frontend app.
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
// 