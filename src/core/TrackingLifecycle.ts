import type { EnrollmentPhase, TrackingStatus } from "./TrackingState.ts";

const VALID_ENROLLMENT_TRANSITIONS: Record<EnrollmentPhase, EnrollmentPhase[]> = {
  IDLE: ["CAMERA_READY", "IDLE"],
  CAMERA_READY: ["WAITING_FOR_OBJECT", "IDLE"],
  WAITING_FOR_OBJECT: ["OBJECT_CANDIDATE", "IDLE", "CAMERA_READY"],
  OBJECT_CANDIDATE: ["SAMPLE_COLLECTION", "WAITING_FOR_OBJECT", "WAITING_FOR_SECOND_VIEW", "IDLE"],
  SAMPLE_COLLECTION: ["PROFILE_VALIDATION", "WAITING_FOR_SECOND_VIEW", "OBJECT_CANDIDATE", "WAITING_FOR_OBJECT", "IDLE"],
  WAITING_FOR_SECOND_VIEW: ["SAMPLE_COLLECTION", "OBJECT_CANDIDATE", "PROFILE_VALIDATION", "WAITING_FOR_OBJECT", "IDLE"],
  PROFILE_VALIDATION: ["OBJECT_LOCKED", "WAITING_FOR_OBJECT", "IDLE"],
  OBJECT_LOCKED: ["TRACKING", "WAITING_FOR_OBJECT", "IDLE"],
  TRACKING: ["WAITING_FOR_OBJECT", "IDLE"],
};

const VALID_TRACKING_TRANSITIONS: Record<TrackingStatus, TrackingStatus[]> = {
  idle: ["searching", "tracking", "idle"],
  searching: ["tracking", "lost", "idle", "searching"],
  tracking: ["lost", "reacquiring", "searching", "idle", "tracking"],
  lost: ["reacquiring", "tracking", "searching", "idle", "lost"],
  reacquiring: ["tracking", "lost", "searching", "idle", "reacquiring"],
};

export class TrackingLifecycle {
  private enrollmentPhase: EnrollmentPhase = "IDLE";
  private trackingStatus: TrackingStatus = "idle";

  public getEnrollmentPhase(): EnrollmentPhase {
    return this.enrollmentPhase;
  }

  public getTrackingStatus(): TrackingStatus {
    return this.trackingStatus;
  }

  public transitionEnrollment(next: EnrollmentPhase): boolean {
    const allowed = VALID_ENROLLMENT_TRANSITIONS[this.enrollmentPhase];
    if (!allowed.includes(next)) {
      return false;
    }
    this.enrollmentPhase = next;
    return true;
  }

  public transitionTracking(next: TrackingStatus): boolean {
    const allowed = VALID_TRACKING_TRANSITIONS[this.trackingStatus];
    if (!allowed.includes(next)) {
      return false;
    }
    this.trackingStatus = next;
    return true;
  }

  public reset(): void {
    this.enrollmentPhase = "IDLE";
    this.trackingStatus = "idle";
  }
}
