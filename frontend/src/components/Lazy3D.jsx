// Lazily loaded 3D views. three.js and its React bindings are the largest part of
// the bundle, so they are fetched only when a 3D view is first rendered.
import React, { Suspense, lazy } from "react";

const analytical = () => import("./AnalyticalViews.jsx");

function deferred(load, name) {
  const Component = lazy(() => load().then((module) => ({ default: module[name] })));
  function Deferred(props) {
    return (
      <Suspense fallback={<div className="lazy-3d-loading" role="status">Loading 3D view…</div>}>
        <Component {...props} />
      </Suspense>
    );
  }
  Deferred.displayName = `Lazy(${name})`;
  return Deferred;
}

export const CodeMetropolis = deferred(() => import("./CodeMetropolis.jsx"), "default");
export const TestStars = deferred(analytical, "TestStars");
export const CodeMRI = deferred(analytical, "CodeMRI");
export const EvolutionSculpture = deferred(analytical, "EvolutionSculpture");
export const RiskTerrain = deferred(analytical, "RiskTerrain");
