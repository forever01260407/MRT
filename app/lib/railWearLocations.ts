import type { RailDirection } from "./railWear";

export const wearStations = [
  { id: "Y19", name: "新北產業園區" }, { id: "Y18", name: "幸福" },
  { id: "Y17", name: "頭前庄" }, { id: "Y16", name: "新埔民生" },
  { id: "Y15", name: "板橋" }, { id: "Y14", name: "板新" },
  { id: "Y13", name: "中原" }, { id: "Y12", name: "橋和" },
  { id: "Y11", name: "中和" }, { id: "Y10", name: "景安" },
  { id: "Y9", name: "景平" }, { id: "Y8", name: "秀朗橋" },
  { id: "Y7", name: "十四張" }, { id: "Y6", name: "大坪林" },
];

export const upMonitorAssignments = [
  { numbers: [1, 2], segmentId: "Y8-Y7", fromId: "Y7", toId: "Y8" },
  { numbers: [3, 4, 5, 6, 7], segmentId: "Y11-Y10", fromId: "Y10", toId: "Y11" },
  { numbers: [8, 9], segmentId: "Y12-Y11", fromId: "Y11", toId: "Y12" },
  { numbers: [10, 11], segmentId: "Y15-Y14", fromId: "Y14", toId: "Y15" },
  { numbers: [12], segmentId: "Y16-Y15", fromId: "Y15", toId: "Y16" },
  { numbers: [13], segmentId: "Y18-Y17", fromId: "Y17", toId: "Y18" },
  { numbers: [14, 15], segmentId: "Y19-Y18", fromId: "Y18", toId: "Y19" },
] as const;

export const downMonitorAssignments = [
  { numbers: [1, 2], segmentId: "Y8-Y7", fromId: "Y8", toId: "Y7" },
  { numbers: [3, 4, 5, 6], segmentId: "Y11-Y10", fromId: "Y11", toId: "Y10" },
  { numbers: [7, 8], segmentId: "Y12-Y11", fromId: "Y12", toId: "Y11" },
  { numbers: [9, 10], segmentId: "Y15-Y14", fromId: "Y15", toId: "Y14" },
  { numbers: [11], segmentId: "Y16-Y15", fromId: "Y16", toId: "Y15" },
  { numbers: [12, 13], segmentId: "Y17-Y16", fromId: "Y17", toId: "Y16" },
  { numbers: [14], segmentId: "Y18-Y17", fromId: "Y18", toId: "Y17" },
  { numbers: [15, 16], segmentId: "Y19-Y18", fromId: "Y19", toId: "Y18" },
] as const;

const mileages = {
  up: [101699, 102200, 104614, 105000, 105725, 105845, 105885, 106150, 106455, 109283, 109511, 109800, 112760, 114937, 114993],
  down: [101704, 102200, 104608, 105000, 105712, 105855, 106156, 106460, 109280, 109494, 109815, 111340, 111412, 112770, 114950, 115007],
};

export function getRailWearLocation(direction: RailDirection, pointNumber: number) {
  const assignments = direction === "up" ? upMonitorAssignments : downMonitorAssignments;
  const assignment = assignments.find((item) => (item.numbers as readonly number[]).includes(pointNumber));
  if (!assignment) return null;
  const from = wearStations.find((station) => station.id === assignment.fromId)!;
  const to = wearStations.find((station) => station.id === assignment.toId)!;
  const meters = mileages[direction][pointNumber - 1];
  return { from: from.name, to: to.name, meters, mileage: `${Math.floor(meters / 1000)}K+${String(meters % 1000).padStart(3, "0")}m` };
}
