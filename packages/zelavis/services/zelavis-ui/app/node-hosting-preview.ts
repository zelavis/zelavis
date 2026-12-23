import { link, node } from "./dom.ts";
import { card, page, resourceNotice } from "./page-kit.ts";

export function nodeHostingPreview() {
  const field = (title: string, placeholder: string) =>
    node("label", {}, node("span", {}, title), node("input", { placeholder, disabled: "" }));
  return page(
    node("div", { class: "actions" }, link("Back to Settings", "/settings")),
    resourceNotice("Preview only", "Node.js app hosting is not implemented. These controls are examples and cannot create, configure, or run an app."),
    card("Node.js app settings",
      node("div", { class: "form" },
        field("Node.js version", "Select a version"),
        field("Application start command", "Set a start command"),
        field("Environment variables", "Configure environment variables"),
        node("div", { class: "actions" }, node("button", { type: "button", disabled: "" }, "Save settings")))),
    card("Dependencies",
      node("p", {}, "Install or reinstall the app's dependencies using its own dependency files and lockfile."),
      node("div", { class: "actions" }, node("button", { type: "button", disabled: "" }, "Install dependencies"))),
    card("Logs",
      node("p", {}, "Application logs will appear here when Node.js hosting is implemented.")));
}
