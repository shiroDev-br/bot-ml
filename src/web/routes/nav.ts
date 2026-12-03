import type { User } from '../../db/repos/users.js';
import type { NavItem } from '../views/ui.js';

export const adminNav = (active: 'overview' | 'clients' | 'collector' | ''): NavItem[] => [
  { href: '/admin', label: 'Visão geral', icon: 'home', active: active === 'overview' },
  { href: '/admin/clientes', label: 'Clientes', icon: 'users', active: active === 'clients' },
  { href: '/admin/coletor', label: 'Coletor', icon: 'radar', active: active === 'collector' },
];

export type ClientSection = 'home' | 'filters' | 'connections' | 'sending' | 'users' | '';

export const clientNav = (clientId: number, active: ClientSection): NavItem[] => [
  { href: `/c/${clientId}`, label: 'Visão geral', icon: 'home', active: active === 'home' },
  { href: `/c/${clientId}/filtros`, label: 'Ofertas e filtros', icon: 'filter', active: active === 'filters' },
  { href: `/c/${clientId}/conexoes`, label: 'Conexões', icon: 'plug', active: active === 'connections' },
];

/** Abas das páginas de cliente (o admin vê também Envio e Usuários). */
export function clientTabs(user: User, clientId: number, active: ClientSection): NavItem[] {
  const base = clientNav(clientId, active);
  if (user.role !== 'admin') return base;
  return [
    ...base,
    { href: `/c/${clientId}/envio`, label: 'Ritmo de envio', icon: 'sliders', active: active === 'sending' },
    { href: `/c/${clientId}/usuarios`, label: 'Usuários', icon: 'user', active: active === 'users' },
  ];
}

/** Menu lateral: admin vê a administração; o cliente vê as seções do próprio painel. */
export const sidebarFor = (user: User, clientId: number, active: ClientSection) =>
  user.role === 'admin' ? adminNav('clients') : clientNav(clientId, active);
