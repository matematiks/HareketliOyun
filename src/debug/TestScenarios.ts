export interface ManualTestScenario {
  id: number;
  title: string;
  expectedBehavior: string;
  status: "untested" | "pass" | "fail";
  recordedStatus: string;
  recordedConfidence: string;
  recordedQuality: string;
  recordedFps: string;
  recordedReIdMs: string;
  falsePositives: number;
  falseNegatives: number;
  idSwitches: number;
  reIdSuccess: "n/a" | "yes" | "no";
  notes: string;
}

export function createTenTestScenarios(): ManualTestScenario[] {
  return [
    {
      id: 1,
      title: "Normal lighting and ordinary movement",
      expectedBehavior:
        "Auto-enroll in 1-2s inside target zone; smooth continuous tracking across full frame after zone disappears.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 2,
      title: "Same-color distractor objects",
      expectedBehavior:
        "Enrolled object remains locked without jumping to a same-colored background, clothing, or distractor.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 3,
      title: "Fast object movement",
      expectedBehavior:
        "One Euro Filter tracks fast sweeps with low lag; if lost, full-frame re-ID recovers identity.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 4,
      title: "Object rotation and orientation changes",
      expectedBehavior:
        "Confidence/quality reflect orientation shifts; conservative profile updates only when thresholds are met.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 5,
      title: "Partial occlusion by a hand",
      expectedBehavior:
        "Online profile updates are blocked during low-quality partial occlusion; tracking recovers cleanly when uncovered.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 6,
      title: "Object leaving and re-entering the frame",
      expectedBehavior:
        "Transitions to LOST outside frame; re-identifies anywhere in the full frame on re-entry and reports reIdMs.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 7,
      title: "Lighting changes",
      expectedBehavior:
        "Remains stable under moderate indoor lighting shifts; blocks unsafe profile updates during severe glare/dimming.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 8,
      title: "Two similar objects of the same category",
      expectedBehavior:
        "Distinguishes the enrolled instance (e.g. red racket A) from a visually similar second object (racket B).",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 9,
      title: "Long-duration performance",
      expectedBehavior:
        "Stable FPS and memory over several minutes without identity drift or UI slowdown.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
    {
      id: 10,
      title: "Offline operation after model assets are cached",
      expectedBehavior:
        "Engine starts and tracks normally with network disabled once model assets are cached locally.",
      status: "untested",
      recordedStatus: "-",
      recordedConfidence: "-",
      recordedQuality: "-",
      recordedFps: "-",
      recordedReIdMs: "-",
      falsePositives: 0,
      falseNegatives: 0,
      idSwitches: 0,
      reIdSuccess: "n/a",
      notes: "",
    },
  ];
}
