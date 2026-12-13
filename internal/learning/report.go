package learning

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Report contains only aggregates. It is read from a local admin CLI, not a public API.
type Report struct {
	Days                 int     `json:"days"`
	Pending              int64   `json:"pending"`
	Retrying             int64   `json:"retrying"`
	OldestPendingSeconds int64   `json:"oldest_pending_seconds"`
	Rejections           int64   `json:"rejected_records"`
	Daily                []Daily `json:"daily"`
}
type Daily struct {
	Day     string  `json:"day_bj"`
	Kind    string  `json:"kind"`
	Scope   string  `json:"scope"`
	Outcome string  `json:"outcome"`
	Events  int64   `json:"events"`
	MeanMs  float64 `json:"mean_ms"`
}

func ReadReport(parent context.Context, db *sql.DB, days int) (Report, error) {
	if days < 1 || days > 90 {
		return Report{}, errors.New("days must be between 1 and 90")
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	report := Report{Days: days, Daily: []Daily{}}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return report, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `
   SELECT count(*), count(*) FILTER(WHERE attempts>0),
          COALESCE(floor(extract(epoch FROM NOW() - min(created_at))),0)::bigint
   FROM learning_outbox WHERE sent_at IS NULL`).Scan(&report.Pending, &report.Retrying, &report.OldestPendingSeconds)
	if err != nil {
		return report, err
	}
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM learning_rejections
   WHERE rejected_at >= ((NOW() AT TIME ZONE 'Asia/Shanghai')::date - ($1::integer-1))::timestamp AT TIME ZONE 'Asia/Shanghai'`, days).Scan(&report.Rejections)
	if err != nil {
		return report, err
	}
	rows, err := tx.QueryContext(ctx, `
    SELECT day_bj::text,kind,scope,outcome,sum(events),round(sum(total_ms)::numeric / NULLIF(sum(events),0),2)
    FROM learning_daily
    WHERE day_bj BETWEEN (NOW() AT TIME ZONE 'Asia/Shanghai')::date - ($1::integer-1) AND (NOW() AT TIME ZONE 'Asia/Shanghai')::date
    GROUP BY day_bj,kind,scope,outcome
    ORDER BY day_bj DESC,kind,scope,outcome`, days)
	if err != nil {
		return report, err
	}
	defer rows.Close()
	for rows.Next() {
		var d Daily
		if err = rows.Scan(&d.Day, &d.Kind, &d.Scope, &d.Outcome, &d.Events, &d.MeanMs); err != nil {
			return report, err
		}
		report.Daily = append(report.Daily, d)
	}
	if err = rows.Err(); err != nil {
		return report, err
	}
	return report, tx.Commit()
}
