import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { StandingsTable } from "../components/leagues/StandingsTable";

const standings = [
  { userId: "u1", username: "alice", squadName: "Alpha", rank: 1, totalPoints: 120, bestGameweekPoints: 60 },
  { userId: "u2", username: "bob", squadName: "Beta", rank: 2, totalPoints: 100, bestGameweekPoints: 55 },
] as any;

describe("StandingsTable mobile cards (#703)", () => {
  it("renders one card per standing with the same fields as a row", () => {
    render(<StandingsTable standings={standings} entryFee={10} />);

    const cards = screen.getAllByTestId("standings-card");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText("@alice")).toBeInTheDocument();
    expect(within(cards[0]).getByText(/120/)).toBeInTheDocument();
    expect(within(cards[0]).getByText("Pending Fee")).toBeInTheDocument();
  });

  it("keeps the table hidden below md and shown from md up", () => {
    const { container } = render(<StandingsTable standings={standings} entryFee={0} />);

    expect(container.querySelector("table")?.className).toContain("hidden md:table");
    expect(screen.getAllByTestId("standings-card")[0]).toHaveTextContent("Free league");
  });

  it("opens the manager when a card is activated", () => {
    const onSelect = vi.fn();
    render(<StandingsTable standings={standings} entryFee={10} onSelectEntry={onSelect} />);

    fireEvent.click(screen.getAllByTestId("standings-card")[1]);

    expect(onSelect).toHaveBeenCalledWith("u2");
  });
});
