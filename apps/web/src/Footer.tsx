interface FooterLink {
  label: string;
  href: string;
  external?: boolean;
}

interface FooterColumn {
  heading: string;
  links: FooterLink[];
}

const REPO_URL = "https://github.com/Nithin0620/DBNodesFS";

const COLUMNS: FooterColumn[] = [
  {
    heading: "Product",
    links: [
      { label: "Overview", href: "#top" },
      { label: "Architecture", href: "#architecture" },
      { label: "Features", href: "#simulator" },
      { label: "How It Works", href: "#how-it-works" },
    ],
  },
  {
    heading: "Project",
    links: [
      { label: "About DBNodeFS", href: `${REPO_URL}#readme`, external: true },
      { label: "Technology Stack", href: "#architecture" },
      { label: "GitHub Repository", href: REPO_URL, external: true },
      { label: "Deployment", href: `${REPO_URL}/blob/main/plan_deployment.md`, external: true },
    ],
  },
  {
    heading: "Resources",
    links: [
      { label: "Documentation", href: `${REPO_URL}/blob/main/docs/architecture.md`, external: true },
      { label: "API Reference", href: `${REPO_URL}/blob/main/design.md`, external: true },
      { label: "GitHub", href: REPO_URL, external: true },
      { label: "Changelog", href: `${REPO_URL}/commits/main`, external: true },
    ],
  },
];

export default function Footer() {
  return (
    <footer className="dbn-footer" aria-label="DBNodeFS footer">
      <div className="dbn-footer-upper">
        <div className="dbn-footer-brand">
          <a href="#top" className="dbn-footer-wordmark" aria-label="DBNodeFS home">
            <svg width="24" height="24" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <path
                d="M7 10.5L16 5.5L25 10.5V21.5L16 26.5L7 21.5V10.5Z"
                stroke="#173F83"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <circle cx="16" cy="16" r="3.2" fill="#173F83" />
              <path
                d="M16 5.5V12.8M7 21.5L13.2 17.8M25 21.5L18.8 17.8"
                stroke="#173F83"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
            <span>DBNodeFS</span>
          </a>

          <p className="dbn-footer-desc">
            Distributed file storage, built for reliability. Store, replicate, and access your files across a network of nodes.
          </p>

          <p className="dbn-footer-copy">
            © 2026 DBNodeFS. All rights reserved.
          </p>
        </div>

        {COLUMNS.map((column) => (
          <nav key={column.heading} aria-label={column.heading}>
            <h2 className="dbn-footer-heading">{column.heading}</h2>
            <ul className="dbn-footer-list">
              {column.links.map((link) => (
                <li key={link.label}>
                  <a
                    href={link.href}
                    className="dbn-footer-link"
                    {...(link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>

      <div className="dbn-footer-art" role="img" aria-label="Vintage navy engraving illustration of a train and passengers at a station" />
    </footer>
  );
}
