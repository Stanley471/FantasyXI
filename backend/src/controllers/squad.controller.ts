import { Request, Response, NextFunction } from "express";
import {
  squadService,
  SquadForbiddenError,
  SquadRevisionConflictError,
  ChipUnavailableError,
  ChipCancellationLockedError,
} from "../services/squad/squadService.js";
import {
  SquadValidationError,
  SquadLockedError,
} from "../services/squad/squadValidator.js";
import {
  withSquadLock,
  SquadLockConflictError,
} from "../services/lockManager.js";
import { scoringService } from "../services/scoring/scoringService.js";
import { DraftOwnershipConflictError } from "../services/draft/draftOwnershipService.js";
import {
  teamRatingService,
  TeamRatingNotFoundError,
} from "../services/analytics/teamRatingService.js";
import {
  doubleGameweekAdvisorService,
  DoubleGameweekAdvisorNotFoundError,
  DoubleGameweekAdvisorValidationError,
} from "../services/fpl/doubleGameweekAdvisorService.js";
import {
  rateMyTeamService,
  RateMyTeamNotFoundError,
} from "../services/squad/rateMyTeamService.js";

/**
 * Squad Controller.
 *
 * Handles creation, updates, validation, and scoring calculation for user fantasy squads.
 *
 * Laravel equivalent: Like app/Http/Controllers/SquadController.php using
 * dedicated FormRequests and SquadService with authorization checks.
 */

export async function createSquad(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required to create a squad",
      });
      return;
    }

    // Always derive userId from authenticated token — ignore client-supplied userId
    const squad = await squadService.createSquad({
      ...req.body,
      userId: req.user.id,
    });

    res.status(201).json({
      success: true,
      message: "Fantasy squad created successfully",
      data: squad,
    });
  } catch (error) {
    if (error instanceof SquadValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
        errors: { squad: error.errors },
      });
      return;
    }
    next(error);
  }
}

export async function getSquadById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const squad = await squadService.getSquad(id as string);
    res.json({
      success: true,
      data: squad,
    });
  } catch (error) {
    if (error instanceof SquadValidationError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

export async function previewCaptaincySwap(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const parseOptionalPlayerId = (value: unknown): number | undefined => {
      if (value === undefined || value === null || value === "") return undefined;
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : Number.NaN;
    };
    const captainId = parseOptionalPlayerId(req.body?.captainId);
    const viceCaptainId = parseOptionalPlayerId(req.body?.viceCaptainId);
    if (Number.isNaN(captainId) || Number.isNaN(viceCaptainId)) {
      res.status(400).json({
        success: false,
        message: "captainId and viceCaptainId must be positive integer player IDs",
      });
      return;
    }

    const preview = await squadService.previewCaptaincySwap(
      req.params.id as string,
      { captainId, viceCaptainId },
      req.user.id
    );
    res.json({ success: true, data: preview });
  } catch (error) {
    if (error instanceof SquadValidationError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof SquadForbiddenError) {
      res.status(403).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/v1/squads/:id/rate-my-team?horizon=5
 * Tactical breakdown of squad balance, fixture difficulty, captaincy and risk.
 */
export async function getRateMyTeam(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const horizon = req.query.horizon === undefined ? 5 : Number(req.query.horizon);
    if (!Number.isInteger(horizon) || horizon < 1 || horizon > 10) {
      res.status(400).json({ success: false, message: "horizon must be between 1 and 10" });
      return;
    }

    const report = await rateMyTeamService.analyzeSquad(req.params.id as string, horizon);
    res.status(200).json({ success: true, data: report });
  } catch (error) {
    if (error instanceof RateMyTeamNotFoundError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function updateSquad(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required to update squad",
      });
      return;
    }

    const { id } = req.params;
    const userId = req.user.id;
    // Pass authenticated user ID for ownership verification under distributed lock
    const squad = await withSquadLock(id as string, async () => {
      return await squadService.updateSquad(
        id as string,
        req.body,
        userId
      );
    });

    res.json({
      success: true,
      message: "Squad updated successfully",
      data: squad,
    });
  } catch (error) {
    if (error instanceof SquadLockConflictError) {
      res.status(409).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof SquadRevisionConflictError) {
      res.status(409).json({
        success: false,
        message: error.message,
        data: {
          revision: error.currentRevision.toISOString(),
        },
      });
      return;
    }
    if (error instanceof SquadForbiddenError) {
      res.status(403).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof DraftOwnershipConflictError) {
      res.status(409).json({
        success: false,
        message: error.message,
        conflicts: error.conflicts,
      });
      return;
    }
    if (error instanceof SquadLockedError) {
      res.status(403).json({
        success: false,
        message: error.message,
        deadline: error.deadline,
      });
      return;
    }
    if (error instanceof SquadValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
        errors: { squad: error.errors },
      });
      return;
    }
    next(error);
  }
}

export async function getMySquads(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    const squads = await squadService.getUserSquads(req.user.id);
    res.json({
      success: true,
      data: squads,
    });
  } catch (error) {
    next(error);
  }
}

export async function getUserSquads(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { userId } = req.params;
    const squads = await squadService.getUserSquads(userId as string);
    res.json({
      success: true,
      data: squads,
    });
  } catch (error) {
    next(error);
  }
}

export async function getSquadValuation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id } = req.params;
    const valuation = await squadService.getSquadValuation(id as string);
    res.json({
      success: true,
      data: valuation,
    });
  } catch (error) {
    if (error instanceof SquadValidationError) {
      res.status(404).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/v1/squads/:id/rating?gameweekId=...
 * Rate My Team breakdown (issue #604).
 */
export async function getTeamRating(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawGameweekId = req.query.gameweekId;
    let gameweekId: number | undefined;
    if (rawGameweekId !== undefined) {
      const parsed = Number(rawGameweekId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ success: false, message: "gameweekId must be a positive integer" });
        return;
      }
      gameweekId = parsed;
    }

    const rating = await teamRatingService.getSquadRating(req.params.id as string, gameweekId);
    res.json({ success: true, data: rating });
  } catch (error) {
    if (error instanceof TeamRatingNotFoundError) {
      res.status(404).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/v1/squads/:id/dgw-advisor?gameweekId=...
 * Automated double gameweek captaincy and chip advisor (issue #605).
 */
export async function getDoubleGameweekAdvisor(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawGameweekId = req.query.gameweekId ?? req.params.gameweekId;
    let gameweekId: number | undefined;
    if (rawGameweekId !== undefined && rawGameweekId !== "") {
      const parsed = Number(rawGameweekId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ success: false, message: "gameweekId must be a positive integer" });
        return;
      }
      gameweekId = parsed;
    }

    const advice = await doubleGameweekAdvisorService.getAdvisorForSquad(
      req.params.id as string,
      gameweekId
    );
    res.json({ success: true, data: advice });
  } catch (error) {
    if (
      error instanceof DoubleGameweekAdvisorNotFoundError ||
      error instanceof DoubleGameweekAdvisorValidationError
    ) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}

export async function calculateGameweekScore(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { id, gameweekId } = req.params;
    const parsedGw = parseInt(gameweekId as string, 10);
    if (isNaN(parsedGw)) {
      res.status(400).json({
        success: false,
        message: "Invalid gameweek ID",
      });
      return;
    }

    const result = await scoringService.calculateAndPersistSquadScore(
      id as string,
      parsedGw
    );

    res.json({
      success: true,
      message: `Score calculated for gameweek ${parsedGw}`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function activateChip(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.id) {
      res.status(401).json({
        success: false,
        message: "Authentication required to play a chip",
      });
      return;
    }

    const { id } = req.params;
    const { chipType, gameweekId } = req.body;
    const parsedGw = parseInt(gameweekId, 10);
    if (!chipType || isNaN(parsedGw)) {
      res.status(400).json({
        success: false,
        message: "chipType and a numeric gameweekId are required",
      });
      return;
    }

    const usage = await squadService.activateChip(
      id as string,
      chipType,
      parsedGw,
      req.user.id
    );

    res.status(201).json({
      success: true,
      message: `${chipType} activated for gameweek ${parsedGw}`,
      data: usage,
    });
  } catch (error) {
    if (error instanceof SquadForbiddenError) {
      res.status(403).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof SquadLockedError) {
      res.status(403).json({
        success: false,
        message: error.message,
        deadline: error.deadline,
      });
      return;
    }
    if (error instanceof ChipUnavailableError) {
      res.status(409).json({
        success: false,
        message: error.message,
      });
      return;
    }
    if (error instanceof SquadValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

export async function cancelChip(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user?.id) {
      res.status(401).json({ success: false, message: "Authentication required to cancel a chip" });
      return;
    }
    const gameweekId = Number(req.params.gameweekId);
    if (!Number.isInteger(gameweekId) || gameweekId < 1) {
      res.status(400).json({ success: false, message: "A valid gameweekId is required" });
      return;
    }
    const usage = await squadService.cancelChip(req.params.id as string, gameweekId, req.user.id);
    res.status(200).json({ success: true, message: "Chip cancelled and squad restored", data: usage });
  } catch (error) {
    if (error instanceof ChipCancellationLockedError) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof SquadForbiddenError) {
      res.status(403).json({ success: false, message: error.message });
      return;
    }
    if (error instanceof ChipUnavailableError || error instanceof SquadValidationError) {
      res.status(400).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
}
