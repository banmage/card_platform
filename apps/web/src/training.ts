import type { TrialDealSetup } from '@card-platform/pig-domain';
import {
  buildTrainingDealContext,
  deriveTrainingDealSeed,
  trainingBucketForIndex,
  trainingScoresForBucket,
  type TrainingBucket,
} from '@card-platform/pig-trainer';

export {
  buildTrainingDealContext,
  deriveTrainingDealSeed,
  trainingBucketForIndex,
  trainingScoresForBucket,
  type TrainingBucket,
};

/** A completed training run handed back to the table for recorded replay. */
export interface TrainingReplayRequest {
  readonly label: string;
  readonly deal: TrialDealSetup;
}
