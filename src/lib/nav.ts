export interface NavItem {
  id: string;
  label: string;
  icon: string;
  soon?: boolean;
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

// Streamlined to the services actually installed and active on this router.
export const nav: NavGroup[] = [
  {
    label: 'General',
    items: [
      { id: 'map', label: 'Network Map', icon: 'i-map' },
      { id: 'devices', label: 'Devices', icon: 'i-clients' },
      { id: 'jiotv', label: 'JioTV', icon: 'd-tv' },
      { id: 'usteer', label: 'uSteer Roaming', icon: 'd-router' },
      { id: 'traffic', label: 'Traffic Monitor', icon: 'i-qos' },
      { id: 'usage', label: 'Usage History', icon: 'i-qos' },
      { id: 'parental', label: 'Parental Controls', icon: 'i-kids' },
      { id: 'aiprotect', label: 'Network Protection', icon: 'i-shield' }
    ]
  },
  {
    label: 'Router Setup',
    items: [
      { id: 'wireless', label: 'Wireless', icon: 'i-wifi' },
      { id: 'wan', label: 'Internet (WAN)', icon: 'i-wan' },
      { id: 'lan', label: 'LAN', icon: 'i-lan' },
      { id: 'portfwd', label: 'Port Forwarding', icon: 'i-port' },
      { id: 'firewall', label: 'Firewall', icon: 'i-fire' },
      { id: 'admin', label: 'Administration', icon: 'i-admin' },
      { id: 'log', label: 'System Log', icon: 'i-log' }
    ]
  },
  {
    label: 'System',
    items: [
      { id: 'firmware', label: 'Firmware', icon: 'i-power' },
      { id: 'software', label: 'Software', icon: 'i-pkg' }
    ]
  }
];

export const titles: Record<string, string> = Object.fromEntries(
  nav.flatMap((g) => g.items.map((i) => [i.id, i.label]))
);
