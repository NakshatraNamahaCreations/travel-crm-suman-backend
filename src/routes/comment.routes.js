import { Router } from 'express';
import { listComments, listTasks, createComment, updateComment } from '../controllers/comment.controller.js';
import { protect } from '../middleware/auth.js';
import { ApiError } from '../utils/ApiError.js';

const router = Router();
router.use(protect);

router.get('/tasks', listTasks);
router.get('/', listComments);
router.post('/', createComment);
router.patch('/:id', updateComment);
// Comments and tasks are the trip's history: nobody deletes them, admins included. A task is
// closed by resolving it instead. Answered explicitly so an old app version gets a clear reason.
router.delete('/:id', (req, res, next) => next(ApiError.forbidden('Comments and tasks cannot be deleted. Resolve the task instead.')));

export default router;
