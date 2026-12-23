"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import type z from "zod";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CONDITION_OPERATORS, conditionConfig } from "@/engine/node-config";

export type ConditionFormValues = z.infer<typeof conditionConfig>;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: ConditionFormValues) => void;
  defaultValues: Partial<ConditionFormValues>;
}

const withDefaults = (values: Partial<ConditionFormValues>): ConditionFormValues => ({
  left: values.left ?? "",
  operator: values.operator ?? "equals",
  right: values.right ?? "",
});

export const ConditionDialog = ({ open, onOpenChange, onSubmit, defaultValues }: Props) => {
  const form = useForm<ConditionFormValues>({
    resolver: zodResolver(conditionConfig),
    defaultValues: withDefaults(defaultValues),
  });

  useEffect(() => {
    if (open) form.reset(withDefaults(defaultValues));
  }, [open, defaultValues, form]);

  const needsRight = !["is_empty", "is_not_empty"].includes(form.watch("operator"));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Condition</DialogTitle>
          <DialogDescription>
            The run continues from the matching output. The other branch is skipped.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-6"
            onSubmit={form.handleSubmit((values) => {
              onSubmit(values);
              onOpenChange(false);
            })}
          >
            <FormField
              control={form.control}
              name="left"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Value</FormLabel>
                  <FormControl>
                    <Input placeholder="{{myApiCall.httpResponse.data.total}}" className="font-mono" {...field} />
                  </FormControl>
                  <FormDescription>Usually a variable from an earlier node.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="operator"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Check</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {Object.entries(CONDITION_OPERATORS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            {needsRight && (
              <FormField
                control={form.control}
                name="right"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Compare with</FormLabel>
                    <FormControl>
                      <Input placeholder="100" className="font-mono" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            <DialogFooter>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
};
