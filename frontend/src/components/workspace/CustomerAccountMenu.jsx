import { LogOut, Moon, Sun, UserRound } from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import "./customer-workspace-interactions.css";

export default function CustomerAccountMenu({
  name,
  theme,
  onToggleTheme,
  onSignOut,
}) {
  const navigate = useNavigate();
  const displayName = name?.trim() || "My account";
  const initials = displayName
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        type="button"
        className="gw-round ptg-account-trigger"
        aria-label="Account menu"
      >
        <UserRound aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={10}
        className="ptg-account-menu"
        data-theme={theme}
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="ptg-account-heading">
            <span className="ptg-account-avatar" aria-hidden="true">
              {initials}
            </span>
            <span className="ptg-account-copy">
              <strong>{displayName}</strong>
              <small>PayTeam account</small>
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator className="ptg-account-divider" />
        <DropdownMenuItem
          className="ptg-account-item"
          onClick={() => navigate("/user/profile")}
        >
          <UserRound aria-hidden="true" /> My profile
        </DropdownMenuItem>
        {onToggleTheme && (
          <DropdownMenuItem
            className="ptg-account-item"
            onClick={onToggleTheme}
          >
            {theme === "dark" ? (
              <Sun aria-hidden="true" />
            ) : (
              <Moon aria-hidden="true" />
            )}
            {theme === "dark"
              ? "Switch to light theme"
              : "Switch to dark theme"}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          className="ptg-account-item ptg-account-signout"
          onClick={onSignOut}
        >
          <LogOut aria-hidden="true" /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
