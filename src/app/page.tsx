"use client";

import { useEffect, useRef } from "react";

export default function CampusKartApp() {
  const outlet = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let mounted = true;

    import("@/ui/app.js")
      .then(({ startLegacyApp }) => {
        if (!mounted) return;
        return startLegacyApp(outlet.current);
      })
      .catch((error: unknown) => {
        console.error(error);
        if (outlet.current) {
          outlet.current.innerHTML =
            '<div class="card"><h3>CampusKart could not start</h3><p class="muted">' +
            String(error instanceof Error ? error.message : error) +
            "</p></div>";
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  return (
    <div className="site-layout">
      <div id="header" />
      <div id="strips" />
      <div id="herohost" />
      <main>
        <div className="wrap" id="app" ref={outlet} />
      </main>
      <footer className="foot" id="foot" />
      <nav className="bottombar" id="bottombar" aria-label="Mobile" />
      <div id="toast" className="toast" role="status" hidden />
      <div id="modal" hidden />
    </div>
  );
}
