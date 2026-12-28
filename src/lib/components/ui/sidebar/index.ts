import { useSidebar } from "./context.svelte.js";
import Content from "./sidebar-content.svelte";
import Footer from "./sidebar-footer.svelte";
import GroupAction from "./sidebar-group-action.svelte";
import GroupContent from "./sidebar-group-content.svelte";
import GroupLabel from "./sidebar-group-label.svelte";
import Group from "./sidebar-group.svelte";
import Header from "./sidebar-header.svelte";
import Inset from "./sidebar-inset.svelte";
import MenuAction from "./sidebar-menu-action.svelte";
import MenuButton from "./sidebar-menu-button.svelte";
import MenuItem from "./sidebar-menu-item.svelte";
import Menu from "./sidebar-menu.svelte";
import Provider from "./sidebar-provider.svelte";
import Rail from "./sidebar-rail.svelte";
import Root from "./sidebar.svelte";

export {
  Content,
  Footer,
  Group,
  GroupAction,
  GroupContent,
  GroupLabel,
  Header,
  Inset,
  Menu,
  MenuAction,
  MenuButton,
  MenuItem,
  Provider,
  Rail,
  Root,
  //
  Root as Sidebar,
  Content as SidebarContent,
  Footer as SidebarFooter,
  Group as SidebarGroup,
  GroupAction as SidebarGroupAction,
  GroupContent as SidebarGroupContent,
  GroupLabel as SidebarGroupLabel,
  Header as SidebarHeader,
  Inset as SidebarInset,
  Menu as SidebarMenu,
  MenuAction as SidebarMenuAction,
  MenuButton as SidebarMenuButton,
  MenuItem as SidebarMenuItem,
  Provider as SidebarProvider,
  Rail as SidebarRail,
  useSidebar,
};
