import { HttpError } from './errorHandler.js'

export function validateBody(schema) {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body ?? {})
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]
      return next(
        new HttpError(400, firstIssue?.message || 'Invalid request payload.', {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        })
      )
    }
    req.body = parsed.data
    next()
  }
}
