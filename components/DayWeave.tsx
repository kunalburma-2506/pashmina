"use client";
// Today as cloth: one thread per meal, woven through the loom. Skip a meal and its
// thread is pulled out; book it again and it is woven back in.
import type { MealWithStatus } from "./meals";

const ORDER = ["breakfast", "lunch", "snacks", "dinner"];
const WARPS = 14;

export default function DayWeave({ meals }: { meals: MealWithStatus[] }) {
  const x = (i: number) => ((i + 0.5) / WARPS) * 100;
  const y = (row: number) => 13 + row * 22;
  return (
    <svg className="weave" viewBox="0 0 100 92" preserveAspectRatio="none" aria-hidden>
      {Array.from({ length: WARPS }, (_, i) => (
        <line key={i} className="warp" x1={x(i)} x2={x(i)} y1="0" y2="92" vectorEffect="non-scaling-stroke" />
      ))}
      {ORDER.map((type, row) => {
        const meal = meals.find((m) => m.type === type);
        const out = !meal || meal.status === "skipped";
        return (
          <g key={type} data-meal={type}>
            <line className={`weft ${out ? "out" : ""} ${meal?.status === "consumed" ? "done" : ""}`} x1="0" x2="100" y1={y(row)} y2={y(row)} style={{ animationDelay: `${row * 120}ms` }} />
            {Array.from({ length: WARPS }, (_, i) => i)
              .filter((i) => i % 2 === row % 2)
              .map((i) => (
                <line key={i} className="over" x1={x(i)} x2={x(i)} y1={y(row) - 7} y2={y(row) + 7} vectorEffect="non-scaling-stroke" />
              ))}
          </g>
        );
      })}
    </svg>
  );
}
