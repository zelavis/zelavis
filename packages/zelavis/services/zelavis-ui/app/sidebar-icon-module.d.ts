declare module "virtual:zelavis-sidebar-icons" {
  export function sidebarIcons(document: Document, provider: (name: string, document: Document) => Element | undefined): (name: string) => Element | undefined;
}
