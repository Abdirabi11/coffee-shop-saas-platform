import express from "express";
import { HealthController } from "../../controllers/health/health.controller.ts";

const router = express.Router();

router.get("/", HealthController.live);
router.get("/ready", HealthController.ready);

export default router;
