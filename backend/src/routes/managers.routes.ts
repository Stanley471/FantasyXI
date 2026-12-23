import { Router } from "express";
import { optionalAuth } from "../middleware/authMiddleware.js";
import { managerCareer } from "../services/league/careerService.js";

const router = Router();

// GET /api/v1/managers/:userId/career (Public: finished, public leagues only)
router.get("/:userId/career", optionalAuth, managerCareer);

export default router;
